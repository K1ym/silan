import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type net from "node:net";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import {
  createCleanS2Taint,
  filterS2ToolsForCapabilities,
  S2ChunkFolder,
  S2DocCatalogArgsSchema,
  S2DocReadWindowArgsSchema,
  S2DocSearchArgsSchema,
  S2NotePatchBlocksArgsSchema,
  S2RequestConfirmationArgsSchema,
  S2SandboxComputeArgsSchema,
  S2SpreadsheetWriteArgsSchema,
  S2VerifyRecipeArgsSchema,
  type S2BridgeableLeakFirewall,
  type S2ExecutableTool,
  type S2ToolBackend,
  type S2ToolDescriptor,
  type S2ToolInvocationContext,
  type S2ToolRuntimeEnv,
} from "../../../cognition/src/index.ts";
import {
  S2_TOOL_NAMES,
  S2FilesPatchBatchInputSchema,
  type S2PromptBundle,
} from "../../../contracts/src/index.ts";
import {
  capAllows,
  type CapToken,
  type Microkernel,
  type Right,
} from "../../../kernel/src/index.ts";
import type { OutboundLeakFirewall, OutputRedactor } from "../../../secrets/src/index.ts";
import { redactOutboundWireText, sha256Text, type ExecutorToolTranscript } from "./types.ts";

export interface EphemeralMcpBridgeOptions {
  socketDir: string;
  spaceId: string | null;
  backend: S2ToolBackend;
  cap: CapToken;
  allowedRights: readonly Right[];
  allowFileWrite: boolean;
  allowedToolNames?: readonly string[];
  /** Optional explicit directory grant mode flag (defaults to `backend.enableExplicitDirectoryGrants ?? false`). */
  enableExplicitDirectoryGrants?: boolean;
  /** Optional dynamically registered extension tools (e.g. authorized Space `mcp__*` connectors & node tools). */
  extraTools?: readonly S2ExecutableTool[];
  /** Optional OutboundLeakFirewall inspected before dispatching dynamically bridged extension tools. */
  leakFirewall?: OutboundLeakFirewall | S2BridgeableLeakFirewall;
  /** Optional run-scoped S2 prompt bundle providing hot-reloadable `toolPrompts[name].description` overrides. */
  promptBundle?: S2PromptBundle;
  /** Optional Ring-0 kernel for live authority-epoch and capability-lease verification on every MCP request. */
  kernel?: Microkernel;
  /** Optional run-basis validator checked on every MCP discovery and invocation request (revocation fail-closed). */
  validateRunBasis?: () => { ok: true } | { ok: false; reason: string };
  redactor?: OutputRedactor;
  /** Full-Vault redactor for anonymous scrubbing of foreign-space / global secrets on MCP tool results (`RT3-W2-B1`). */
  outboundRedactor?: OutputRedactor;
  signal: AbortSignal;
  onDispatchedEffect?: (effectId: string) => void;
}

export interface EphemeralMcpBridgeHandle {
  readonly socketPath: string;
  readonly token: string;
  getToolTranscripts(): ExecutorToolTranscript[];
  getObservedEffects(): { batchIds: string[]; suspendedFiberIds: string[] };
  getDiscoverySnapshot(): { listCount: number; lastListedTools: string[] };
  close(): Promise<void>;
}

interface BridgeToolAdapter {
  readonly name: string;
  readonly schema: z.ZodObject<z.ZodRawShape>;
  readonly isSupported?: (backend: S2ToolBackend) => boolean;
  readonly invoke: (
    backend: S2ToolBackend,
    args: Record<string, unknown>,
    ctx: S2ToolInvocationContext,
  ) => Promise<unknown>;
}

const EXPLICIT_GRANT_ONLY_KEYS: ReadonlySet<string> = new Set([
  "includeGrants",
  "proposeDirectoryGrant",
  "proposeDirectoryRevoke",
  "requestedTerm",
  "entrustmentTargetPath",
]);

const BUILTIN_S2_NAME_SET: ReadonlySet<string> = new Set<string>(S2_TOOL_NAMES);

/** Explicit security allowlist & typed adapter table for the 9 external MCP bridge builtin tools (never auto-exposes S2-only virtual tools). */
const BRIDGE_TOOL_ADAPTERS: readonly BridgeToolAdapter[] = [
  { name: "doc_catalog", schema: S2DocCatalogArgsSchema, invoke: (b, a, ctx) => b.docCatalog(S2DocCatalogArgsSchema.parse(a), ctx) },
  { name: "doc_read_window", schema: S2DocReadWindowArgsSchema, invoke: (b, a, ctx) => b.docReadWindow(S2DocReadWindowArgsSchema.parse(a), ctx) },
  { name: "doc_search", schema: S2DocSearchArgsSchema, invoke: (b, a, ctx) => b.docSearch(S2DocSearchArgsSchema.parse(a), ctx) },
  { name: "sandbox_compute", schema: S2SandboxComputeArgsSchema, invoke: (b, a, ctx) => b.sandboxCompute(S2SandboxComputeArgsSchema.parse(a), ctx) },
  { name: "verify_recipe", schema: S2VerifyRecipeArgsSchema, invoke: (b, a, ctx) => b.verifyRecipe(S2VerifyRecipeArgsSchema.parse(a), ctx) },
  { name: "note_patch_blocks", schema: S2NotePatchBlocksArgsSchema, invoke: (b, a, ctx) => b.notePatchBlocks(S2NotePatchBlocksArgsSchema.parse(a), ctx) },
  { name: "files_patch_batch", schema: S2FilesPatchBatchInputSchema, invoke: (b, a, ctx) => b.filesPatchBatch(S2FilesPatchBatchInputSchema.parse(a), ctx) },
  {
    name: "spreadsheet_write",
    schema: S2SpreadsheetWriteArgsSchema,
    isSupported: (b) => typeof b.spreadsheetWrite === "function",
    invoke: (b, a, ctx) => {
      if (typeof b.spreadsheetWrite !== "function") {
        throw new Error("SpreadsheetWriteUnavailable: backend does not support spreadsheet_write");
      }
      return b.spreadsheetWrite(S2SpreadsheetWriteArgsSchema.parse(a), ctx);
    },
  },
  { name: "request_confirmation", schema: S2RequestConfirmationArgsSchema, invoke: (b, a, ctx) => b.requestConfirmation(S2RequestConfirmationArgsSchema.parse(a), ctx) },
];

export const MUTATING_MCP_TOOLS: ReadonlySet<string> = new Set([
  "files_patch_batch",
  "spreadsheet_write",
  "note_patch_blocks",
  "request_confirmation",
]);

const EFFECT_REF_ELIGIBLE_BUILTIN_TOOLS: ReadonlySet<string> = new Set([
  "files_patch_batch",
  "spreadsheet_write",
  "request_confirmation",
  "node_dispatch",
  "node_adopt_proposal",
]);

const sha256Buf = (s: string): Buffer => crypto.createHash("sha256").update(s, "utf8").digest();

function isExecutableExtraTool(cand: unknown): cand is S2ExecutableTool {
  if (!cand || typeof cand !== "object") return false;
  const obj = cand as Partial<S2ExecutableTool>;
  return Boolean(
    obj.descriptor &&
      typeof obj.descriptor.name === "string" &&
      typeof obj.validateArgs === "function" &&
      typeof obj.execute === "function",
  );
}

function resolveCandidateExtraTools(params: {
  extraTools?: readonly S2ExecutableTool[];
  backend?: Pick<S2ToolBackend, "extraTools">;
  allowedToolNames?: readonly string[];
}): S2ExecutableTool[] {
  if (params.extraTools !== undefined) {
    return params.extraTools.filter(isExecutableExtraTool);
  }
  const backendExtras = Array.isArray(params.backend?.extraTools)
    ? params.backend.extraTools.filter(isExecutableExtraTool)
    : [];
  if (backendExtras.length === 0 || params.allowedToolNames === undefined) return [];
  const allowedSet = new Set(params.allowedToolNames);
  return backendExtras.filter((t) => allowedSet.has(t.descriptor.name));
}

function filterExtraToolsForCapabilities(params: {
  extraTools: readonly S2ExecutableTool[];
  spaceId: string | null;
  allowFileWrite: boolean;
  allowedRights: readonly Right[];
  allowedToolNames?: readonly string[];
}): S2ExecutableTool[] {
  const rightSet = new Set<Right>(params.allowedRights);
  const nameFilter = params.allowedToolNames !== undefined ? new Set(params.allowedToolNames) : null;
  const seen = new Set<string>();
  const out: S2ExecutableTool[] = [];
  for (const tool of params.extraTools) {
    const desc = tool.descriptor;
    if (!desc.name || BUILTIN_S2_NAME_SET.has(desc.name) || seen.has(desc.name)) continue;
    if (desc.requiresSpace && params.spaceId === null) continue;
    if (desc.requiresFileWrite && !(params.allowFileWrite && params.spaceId !== null)) continue;
    if (!rightSet.has(desc.requiredRight)) continue;
    if (nameFilter && !nameFilter.has(desc.name)) continue;
    seen.add(desc.name);
    out.push(tool);
  }
  return out;
}

/**
 * Returns the exact capability-filtered subset of explicitly adapted builtin bridge tools plus any
 * authorized `extraTools`, using the same `filterS2ToolsForCapabilities` contract as native S2.
 */
export function listAuthorizedBridgeToolNames(params: {
  spaceId: string | null;
  allowFileWrite: boolean;
  allowedRights: readonly Right[];
  allowedToolNames?: readonly string[];
  enableExplicitDirectoryGrants?: boolean;
  extraTools?: readonly S2ExecutableTool[];
  backend?: Pick<S2ToolBackend, "spreadsheetWrite" | "enableExplicitDirectoryGrants" | "extraTools">;
}): string[] {
  const enableExplicit =
    params.enableExplicitDirectoryGrants ?? params.backend?.enableExplicitDirectoryGrants ?? false;
  const enabledDescriptors = filterS2ToolsForCapabilities({
    spaceId: params.spaceId,
    allowFileWrite: params.allowFileWrite && params.spaceId !== null,
    allowedRights: params.allowedRights,
    allowedToolNames: params.allowedToolNames,
    enableExplicitDirectoryGrants: enableExplicit,
  });
  const enabledSet = new Set(enabledDescriptors.map((d) => d.name));
  const builtinNames = BRIDGE_TOOL_ADAPTERS.filter((t) => {
    if (!enabledSet.has(t.name)) return false;
    if (params.backend && t.isSupported && !t.isSupported(params.backend as S2ToolBackend)) return false;
    return true;
  }).map((t) => t.name);

  const candidateExtras = resolveCandidateExtraTools({
    extraTools: params.extraTools,
    backend: params.backend,
    allowedToolNames: params.allowedToolNames,
  });
  const authorizedExtras = filterExtraToolsForCapabilities({
    extraTools: candidateExtras,
    spaceId: params.spaceId,
    allowFileWrite: params.allowFileWrite,
    allowedRights: params.allowedRights,
    allowedToolNames: params.allowedToolNames,
  }).map((t) => t.descriptor.name);

  return [...builtinNames, ...authorizedExtras];
}

/** Extracts structured Silan batch/fiber references returned by mutating/confirmation Silan MCP bridge tools. */
export function extractSilanToolEffectRefs(
  toolName: string,
  rawResult: unknown,
): { batchId?: string; suspendedFiberId?: string } {
  const canonical = toolName.replace(/^(?:mcp__silan__|mcp_silan_|mcp:silan:|silan__|silan[/:])/, "");
  if (!EFFECT_REF_ELIGIBLE_BUILTIN_TOOLS.has(canonical) && !canonical.startsWith("mcp__")) {
    return {};
  }
  const candidates: unknown[] = [];
  if (typeof rawResult === "string") {
    candidates.push(rawResult);
  } else if (rawResult && typeof rawResult === "object") {
    candidates.push(rawResult);
    const content = (rawResult as { content?: unknown }).content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block && typeof block === "object" && typeof (block as { text?: unknown }).text === "string") {
          candidates.push((block as { text: string }).text);
        }
      }
    }
  }
  for (const cand of candidates) {
    let obj: Record<string, unknown> | null = null;
    if (typeof cand === "string") {
      try {
        const parsed = JSON.parse(cand) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>;
      } catch {
        continue;
      }
    } else if (cand && typeof cand === "object" && !Array.isArray(cand)) {
      obj = cand as Record<string, unknown>;
    }
    if (!obj) continue;
    const batchId = typeof obj.batchId === "string" && obj.batchId.length > 0 ? obj.batchId : undefined;
    const isSuspended = obj.status === "suspended" || obj.suspended === true;
    const suspendedFiberId =
      isSuspended && typeof obj.fiberId === "string" && obj.fiberId.length > 0 ? obj.fiberId : undefined;
    if (batchId || suspendedFiberId) {
      return {
        ...(batchId ? { batchId } : {}),
        ...(suspendedFiberId ? { suspendedFiberId } : {}),
      };
    }
  }
  return {};
}

function buildMcpToolAnnotations(descriptor: S2ToolDescriptor): {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
} {
  const isReadOnly = descriptor.effectClass === "pure_read";
  return {
    readOnlyHint: isReadOnly,
    destructiveHint: false,
    idempotentHint: isReadOnly,
    openWorldHint: descriptor.source === "mcp",
  };
}

function buildBuiltinWireInputSchema(
  schema: z.ZodObject<z.ZodRawShape>,
  enableExplicitDirectoryGrants: boolean,
): z.ZodObject<z.ZodRawShape> {
  if (enableExplicitDirectoryGrants) return schema;
  const entries = Object.entries(schema.shape).filter(([key]) => !EXPLICIT_GRANT_ONLY_KEYS.has(key));
  if (entries.length === Object.keys(schema.shape).length) return schema;
  return z.object(Object.fromEntries(entries) as z.ZodRawShape).strict();
}

function buildExtraToolWireInputSchema(descriptor: S2ToolDescriptor): z.ZodTypeAny {
  try {
    const converted = z.fromJSONSchema(descriptor.parameters);
    return converted;
  } catch {
    return z.object({}).passthrough();
  }
}

function checkBridgeLiveAuthority(
  opts: Pick<EphemeralMcpBridgeOptions, "signal" | "validateRunBasis" | "kernel" | "cap" | "spaceId">,
  descriptor?: S2ToolDescriptor,
): { ok: true } | { ok: false; error: string } {
  if (opts.signal.aborted) {
    return { ok: false, error: "ExecutorAborted: step MCP bridge closed" };
  }
  if (opts.validateRunBasis) {
    const basis = opts.validateRunBasis();
    if (!basis.ok) {
      return { ok: false, error: `StaleRunBasis: ${basis.reason}` };
    }
  }
  if (opts.kernel) {
    const epoch = opts.kernel.getAuthorityEpoch();
    const bootNow = opts.kernel.clock.bootNowMs();
    if (opts.cap.issuedEpoch !== epoch) {
      return { ok: false, error: "AuthorityRevoked: authority epoch advanced" };
    }
    if (opts.cap.execExpiresBootMs <= bootNow || opts.cap.kekExpiresBootMs <= bootNow) {
      return { ok: false, error: "CapRevoked: capability lease expired" };
    }
    if (descriptor) {
      const target = opts.spaceId ? `space:${opts.spaceId}` : `compartment:${opts.cap.compartment}`;
      if (
        !capAllows(
          opts.cap,
          { right: descriptor.requiredRight, target, purpose: "*", worldScope: "real" },
          bootNow,
          epoch,
        )
      ) {
        return { ok: false, error: `CapRevoked: missing right '${descriptor.requiredRight}' for '${descriptor.name}'` };
      }
      if (
        descriptor.requiresFileWrite &&
        !capAllows(
          opts.cap,
          { right: "Commit", target: "*", purpose: "file_write", worldScope: "real" },
          bootNow,
          epoch,
        )
      ) {
        return { ok: false, error: `CapRevoked: file_write capability denied for '${descriptor.name}'` };
      }
    }
  }
  return { ok: true };
}

/**
 * Resolves the shared capability description for an authorized bridge tool:
 * uses hot-reloadable `promptBundle.toolPrompts[name].description` when present, else the compiled
 * `S2ToolDescriptor.description` matching `enableExplicitDirectoryGrants`. Never forwards S2-only `snippet` or `guidelines`.
 */
function resolveBridgeToolDescription(
  descriptor: S2ToolDescriptor,
  opts: Pick<EphemeralMcpBridgeOptions, "promptBundle" | "redactor" | "outboundRedactor">,
): string {
  const toolPrompts = opts.promptBundle?.toolPrompts;
  const overrideRaw =
    toolPrompts && Object.hasOwn(toolPrompts, descriptor.name)
      ? toolPrompts[descriptor.name]?.description?.trim()
      : undefined;
  const chosen = overrideRaw || descriptor.description.trim();
  return redactOutboundWireText(chosen, opts.redactor, opts.outboundRedactor);
}

function registerBridgeTools(
  mcp: McpServer,
  opts: EphemeralMcpBridgeOptions,
  enableExplicitDirectoryGrants: boolean,
  descriptorByName: ReadonlyMap<string, S2ToolDescriptor>,
  extraToolsByName: ReadonlyMap<string, S2ExecutableTool>,
  exposedNames: ReadonlySet<string>,
  resolvedDescriptions: ReadonlyMap<string, string>,
  runtimeEnv: S2ToolRuntimeEnv,
  transcripts: ExecutorToolTranscript[],
  observedEffects: { batchIds: string[]; suspendedFiberIds: string[] },
  hideAllForRevokedList: boolean,
): void {
  if (hideAllForRevokedList) return;
  let callSeq = 0;
  const effectiveFirewall = opts.leakFirewall ?? opts.backend.leakFirewall;

  const recordObservedResultEffects = (
    isMutating: boolean,
    out: unknown,
    explicitBatchId?: string,
    explicitSuspendedFiberId?: string | null,
  ) => {
    const parsed = (out && typeof out === "object" ? out : null) as {
      batchId?: string;
      noteId?: string;
      fiberId?: string;
      status?: string;
      suspended?: boolean;
    } | null;
    const batchId = explicitBatchId ?? parsed?.batchId;
    const isSuspended = Boolean(explicitSuspendedFiberId) || parsed?.status === "suspended" || parsed?.suspended === true;
    const fiberId = explicitSuspendedFiberId ?? parsed?.fiberId;
    if (isMutating || batchId || (isSuspended && fiberId)) {
      if (batchId) {
        opts.onDispatchedEffect?.(batchId);
        if (!observedEffects.batchIds.includes(batchId)) observedEffects.batchIds.push(batchId);
      }
      if (fiberId) {
        opts.onDispatchedEffect?.(`fiber:${fiberId}`);
        if (isSuspended && !observedEffects.suspendedFiberIds.includes(fiberId)) {
          observedEffects.suspendedFiberIds.push(fiberId);
        }
      } else if (isMutating && parsed?.noteId) {
        opts.onDispatchedEffect?.(`note:${parsed.noteId}`);
      }
    }
  };

  const runTool = async (
    toolName: string,
    rawArgs: Record<string, unknown>,
    fn: () => Promise<{
      ok: true;
      output: unknown;
      batchId?: string;
      suspendedFiberId?: string | null;
    } | {
      ok: false;
      status: "blocked" | "error";
      errorText: string;
    }>,
    inspectInboundFirewall: boolean,
  ): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> => {
    if (opts.signal.aborted) {
      throw new Error("ExecutorAborted: step MCP bridge closed");
    }
    const descriptor = descriptorByName.get(toolName);
    const isMutating = Boolean(descriptor && (MUTATING_MCP_TOOLS.has(toolName) || descriptor.effectClass !== "pure_read"));
    if (!exposedNames.has(toolName) || !descriptor) {
      const errText =
        opts.spaceId === null && (MUTATING_MCP_TOOLS.has(toolName) || descriptor?.requiresSpace)
          ? `SpaceRequiredForEffectClass: '${toolName}' is disabled in Bot Home (spaceId=null)`
          : `ToolUnavailable: '${toolName}' is disabled for this capability ceiling`;
      transcripts.push({ toolName, status: "blocked", outputSha256: sha256Text(errText), excerpt: errText.slice(0, 400) });
      return { content: [{ type: "text", text: errText }], isError: true };
    }
    const liveAuth = checkBridgeLiveAuthority(opts, descriptor);
    if (!liveAuth.ok) {
      const errText = redactOutboundWireText(liveAuth.error, opts.redactor, opts.outboundRedactor);
      transcripts.push({ toolName, status: "blocked", outputSha256: sha256Text(errText), excerpt: errText.slice(0, 400) });
      return { content: [{ type: "text", text: errText }], isError: true };
    }
    if (!enableExplicitDirectoryGrants) {
      for (const gatedKey of EXPLICIT_GRANT_ONLY_KEYS) {
        if (Object.hasOwn(rawArgs, gatedKey) && rawArgs[gatedKey] !== undefined) {
          const errText = `ExplicitDirectoryGrantsDisabled: parameter '${gatedKey}' is not enabled for this session`;
          transcripts.push({ toolName, status: "blocked", outputSha256: sha256Text(errText), excerpt: errText.slice(0, 400) });
          return { content: [{ type: "text", text: errText }], isError: true };
        }
      }
    }
    if (inspectInboundFirewall && effectiveFirewall) {
      const serializedArgs = JSON.stringify(rawArgs);
      const verdict = effectiveFirewall.inspect(serializedArgs);
      if (verdict.action !== "allow") {
        const errText = redactOutboundWireText(
          `SecretLeakBlocked: MCP bridge blocked outbound secret in '${toolName}' arguments`,
          opts.redactor,
          opts.outboundRedactor,
        );
        transcripts.push({ toolName, status: "blocked", outputSha256: sha256Text(errText), excerpt: errText.slice(0, 400) });
        return { content: [{ type: "text", text: errText }], isError: true };
      }
    }
    if (isMutating) {
      opts.onDispatchedEffect?.(`mcp_pre:${toolName}:${callSeq + 1}`);
    }
    try {
      const res = await fn();
      if (!res.ok) {
        const safeErr = redactOutboundWireText(res.errorText, opts.redactor, opts.outboundRedactor);
        transcripts.push({ toolName, status: res.status, outputSha256: sha256Text(safeErr), excerpt: safeErr.slice(0, 400) });
        return { content: [{ type: "text", text: safeErr }], isError: true };
      }
      const raw = JSON.stringify(res.output);
      const safe = redactOutboundWireText(raw, opts.redactor, opts.outboundRedactor);
      recordObservedResultEffects(isMutating, res.output, res.batchId, res.suspendedFiberId);
      transcripts.push({ toolName, status: "ok", outputSha256: sha256Text(safe), excerpt: safe.slice(0, 400) });
      return { content: [{ type: "text", text: safe }] };
    } catch (err) {
      const msg = redactOutboundWireText(err instanceof Error ? err.message : String(err), opts.redactor, opts.outboundRedactor);
      transcripts.push({ toolName, status: "error", outputSha256: sha256Text(msg), excerpt: msg.slice(0, 400) });
      return { content: [{ type: "text", text: msg }], isError: true };
    }
  };

  const nextCtx = (): S2ToolInvocationContext => {
    callSeq += 1;
    return { signal: opts.signal, cap: opts.cap, stepIndex: callSeq, callId: `mcp_${callSeq}` };
  };

  for (const t of BRIDGE_TOOL_ADAPTERS) {
    if (!exposedNames.has(t.name)) continue;
    const descriptor = descriptorByName.get(t.name);
    const description = resolvedDescriptions.get(t.name);
    if (!descriptor || !description) continue;
    const wireSchema = buildBuiltinWireInputSchema(t.schema, enableExplicitDirectoryGrants);
    mcp.registerTool(
      t.name,
      { description, inputSchema: wireSchema, annotations: buildMcpToolAnnotations(descriptor) },
      async (args: Record<string, unknown>) => {
        const cleanArgs = (args ?? {}) as Record<string, unknown>;
        return runTool(
          t.name,
          cleanArgs,
          async () => ({ ok: true, output: await t.invoke(opts.backend, cleanArgs, nextCtx()) }),
          false,
        );
      },
    );
  }

  for (const [toolName, extraTool] of extraToolsByName.entries()) {
    if (!exposedNames.has(toolName)) continue;
    const descriptor = descriptorByName.get(toolName);
    const description = resolvedDescriptions.get(toolName);
    if (!descriptor || !description) continue;
    const wireSchema = buildExtraToolWireInputSchema(descriptor);
    mcp.registerTool(
      toolName,
      { description, inputSchema: wireSchema, annotations: buildMcpToolAnnotations(descriptor) },
      async (args: unknown) => {
        const cleanArgs = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
        return runTool(
          toolName,
          cleanArgs,
          async () => {
            const parsed = extraTool.validateArgs(cleanArgs);
            if (!parsed.ok) {
              return { ok: false, status: "error", errorText: parsed.error };
            }
            const out = await extraTool.execute(parsed.data, nextCtx(), runtimeEnv);
            if (!out.ok) {
              return { ok: false, status: "blocked", errorText: out.deniedError };
            }
            return {
              ok: true,
              output: out.output,
              batchId: out.batchId,
              suspendedFiberId: out.suspendedFiberId,
            };
          },
          true,
        );
      },
    );
  }
}

/**
 * Starts a step-scoped, `0600` Unix-socket HTTP MCP server authenticated by a 256-bit Bearer token
 * (`timingSafeEqual`), exposing capability-filtered Ring-1.5/Ring-0-mediated Silan builtin tools and
 * authorized dynamic `extraTools` with single-source configurable descriptions aligned to native S2.
 */
export async function startEphemeralMcpBridge(opts: EphemeralMcpBridgeOptions): Promise<EphemeralMcpBridgeHandle> {
  const token = crypto.randomBytes(32).toString("hex");
  const expectedAuthHash = sha256Buf(`Bearer ${token}`);
  const socketPath = path.join(opts.socketDir, "silan-mcp.sock");
  const enableExplicitDirectoryGrants =
    opts.enableExplicitDirectoryGrants ?? opts.backend.enableExplicitDirectoryGrants ?? false;

  const enabledDescriptors = filterS2ToolsForCapabilities({
    spaceId: opts.spaceId,
    allowFileWrite: opts.allowFileWrite && opts.spaceId !== null,
    allowedRights: opts.allowedRights,
    allowedToolNames: opts.allowedToolNames,
    enableExplicitDirectoryGrants,
  });
  const descriptorByName = new Map<string, S2ToolDescriptor>();
  for (const d of enabledDescriptors) {
    descriptorByName.set(d.name, d);
  }

  const exposedOrdered: string[] = [];
  const resolvedDescriptions = new Map<string, string>();
  for (const t of BRIDGE_TOOL_ADAPTERS) {
    const descriptor = descriptorByName.get(t.name);
    if (!descriptor) continue;
    if (t.isSupported && !t.isSupported(opts.backend)) {
      descriptorByName.delete(t.name);
      continue;
    }
    exposedOrdered.push(t.name);
    resolvedDescriptions.set(t.name, resolveBridgeToolDescription(descriptor, opts));
  }

  const candidateExtras = resolveCandidateExtraTools({
    extraTools: opts.extraTools,
    backend: opts.backend,
    allowedToolNames: opts.allowedToolNames,
  });
  const authorizedExtras = filterExtraToolsForCapabilities({
    extraTools: candidateExtras,
    spaceId: opts.spaceId,
    allowFileWrite: opts.allowFileWrite,
    allowedRights: opts.allowedRights,
    allowedToolNames: opts.allowedToolNames,
  });
  const extraToolsByName = new Map<string, S2ExecutableTool>();
  for (const extra of authorizedExtras) {
    descriptorByName.set(extra.descriptor.name, extra.descriptor);
    extraToolsByName.set(extra.descriptor.name, extra);
    exposedOrdered.push(extra.descriptor.name);
    resolvedDescriptions.set(extra.descriptor.name, resolveBridgeToolDescription(extra.descriptor, opts));
  }

  const exposedNames = new Set<string>(exposedOrdered);
  const mountedDescriptors = exposedOrdered
    .map((name) => descriptorByName.get(name))
    .filter((d): d is S2ToolDescriptor => Boolean(d));
  const mountedToolMap = new Map<string, S2ToolDescriptor>(mountedDescriptors.map((d) => [d.name, d]));
  const runtimeEnv: S2ToolRuntimeEnv = {
    backend: opts.backend,
    folder: new S2ChunkFolder({ spaceId: opts.spaceId ?? undefined, beatId: "mcp_bridge" }),
    mountedToolMap,
    mountedTools: [...mountedDescriptors],
    authorizedToolMap: descriptorByName,
    taintRef: { current: createCleanS2Taint() },
  };

  const transcripts: ExecutorToolTranscript[] = [];
  const observedEffects = { batchIds: [] as string[], suspendedFiberIds: [] as string[] };
  const discovery = { listCount: 0, lastListedTools: [] as string[] };
  const sockets = new Set<net.Socket>();
  let closed = false;

  const server = http.createServer((req, res) => {
    void (async () => {
      if (closed || opts.signal.aborted) {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "BridgeClosed" }));
        return;
      }
      const supplied = typeof req.headers.authorization === "string" ? req.headers.authorization.trim() : "";
      if (!crypto.timingSafeEqual(expectedAuthHash, sha256Buf(supplied))) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.byteLength;
        if (total > 2 * 1024 * 1024) {
          res.writeHead(413, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "PayloadTooLarge" }));
          return;
        }
        chunks.push(buf);
      }
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
      }
      const webReq = new Request(`http://localhost${req.url ?? "/mcp"}`, {
        method: req.method ?? "POST",
        headers,
        body: body && body.byteLength > 0 ? new Uint8Array(body) : undefined,
      });

      let rpcMethod: string | undefined;
      if (body && body.byteLength > 0) {
        try {
          const parsedBody = JSON.parse(body.toString("utf8")) as { method?: unknown };
          if (typeof parsedBody?.method === "string") rpcMethod = parsedBody.method;
        } catch {
          /* ignore non-JSON or batched payload */
        }
      }
      const hideAllForRevokedList = rpcMethod === "tools/list" && !checkBridgeLiveAuthority(opts).ok;

      const mcp = new McpServer({ name: "silan-step-mcp-bridge", version: "0.5.0" });
      registerBridgeTools(
        mcp,
        opts,
        enableExplicitDirectoryGrants,
        descriptorByName,
        extraToolsByName,
        exposedNames,
        resolvedDescriptions,
        runtimeEnv,
        transcripts,
        observedEffects,
        hideAllForRevokedList,
      );
      const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
      await mcp.connect(transport);
      try {
        const webRes = await transport.handleRequest(webReq);
        if (rpcMethod === "tools/list" && webRes.status === 200) {
          discovery.listCount += 1;
          discovery.lastListedTools = hideAllForRevokedList ? [] : [...exposedNames];
        }
        const resHeaders: Record<string, string> = {};
        webRes.headers.forEach((val, key) => { resHeaders[key] = val; });
        res.writeHead(webRes.status, resHeaders);
        const out = Buffer.from(await webRes.arrayBuffer());
        res.end(out);
      } finally {
        await transport.close().catch(() => {});
        await mcp.close().catch(() => {});
      }
    })().catch((err) => {
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : "BridgeError" }));
    });
  });

  server.on("connection", (sock) => {
    if (closed) { sock.destroy(); return; }
    sockets.add(sock);
    sock.once("close", () => sockets.delete(sock));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.off("error", reject);
      if (process.platform !== "win32") fs.chmodSync(socketPath, 0o600);
      resolve();
    });
  });

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    for (const s of [...sockets]) { try { s.destroy(); } catch { /* ignore */ } }
    sockets.clear();
    if (server.listening) {
      await new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    }
    try { fs.unlinkSync(socketPath); } catch { /* already gone */ }
  };

  const onAbort = () => { void close(); };
  opts.signal?.addEventListener("abort", onAbort, { once: true });

  return {
    socketPath,
    token,
    getToolTranscripts: () => [...transcripts],
    getObservedEffects: () => ({
      batchIds: [...observedEffects.batchIds],
      suspendedFiberIds: [...observedEffects.suspendedFiberIds],
    }),
    getDiscoverySnapshot: () => ({
      listCount: discovery.listCount,
      lastListedTools: [...discovery.lastListedTools],
    }),
    close: async () => {
      opts.signal?.removeEventListener("abort", onAbort);
      await close();
    },
  };
}
