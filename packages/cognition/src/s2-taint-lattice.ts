import {
  S2TaintStateSchema,
  type S2TaintConfidentiality,
  type S2TaintIntegrity,
  type S2TaintState,
} from "../../contracts/src/index.ts";
import type { TaintLevel } from "../../vm/src/index.ts";
import type { S2ToolDescriptor } from "./s2-aci.ts";
import type { S2HistoryMessage } from "./s2-kernel-helpers.ts";

export type { S2TaintConfidentiality, S2TaintIntegrity, S2TaintState };

export const S2_TAINT_MAX_SOURCES = 64;
const S2_TAINT_MAX_SOURCE_LEN = 256;

const CONTROL_ONLY_TOOLS = new Set(["activate_tools", "request_confirmation"]);

const SPACE_PRIVATE_BUILTIN_TOOLS = new Set([
  "doc_catalog",
  "doc_read_window",
  "doc_search",
  "recall_evidence",
  "memory_search",
  "open_memory",
  "read_mounted_file",
  "write_mounted_file",
  "get_situation",
  "retrieve_structural_tensions",
  "note_patch_blocks",
  "files_patch_batch",
  "sandbox_compute",
  "verify_recipe",
]);

const SPACE_PRIVATE_TOOL_PREFIX_RX =
  /^(?:doc_|note_|file_|files_|memory_|space_|canvas_|wiki_|read_mounted_|write_mounted_|open_memory|recall_evidence|get_situation)/i;

const EXTERNAL_UNTRUSTED_TOOL_RX =
  /(?:^|[_:-])(?:web|browser|clip|clipper|fetch|http|https|url|email|mail|imap|smtp|gmail|outlook|slack|discord|telegram|rss|search_web|web_search|web_fetch)(?:$|[_:-])/i;

const EXTERNAL_EGRESS_OR_WRITE_TOOL_RX =
  /(?:^|[_:-])(?:send|post|publish|upload|export|webhook|email|mail|smtp|slack|discord|telegram|http|fetch|transfer|pay|dispatch)(?:$|[_:-])/i;

const CROSS_BOUNDARY_WRITE_TOOLS = new Set(["files_patch_batch", "write_mounted_file"]);

export interface S2ToolTaintMeta {
  readonly descriptor?: Pick<
    S2ToolDescriptor,
    "name" | "source" | "connectorId" | "rawToolName" | "effectClass" | "requiredRight"
  >;
  readonly arguments?: Record<string, unknown>;
  readonly spaceId?: string | null;
  readonly sourceLabel?: string;
  readonly transport?: "stdio" | "streamable_http";
  readonly trustTier?: string;
  readonly externalUntrusted?: boolean;
  readonly spacePrivate?: boolean;
  readonly isExternalEgress?: boolean;
}

export interface S2TaintGateDecision {
  readonly requiresConfirmation: boolean;
  readonly reason: "clean" | "external_untrusted_egress" | "taint_superposition_egress";
  readonly pcTaint: TaintLevel;
  readonly taintLabels: string[];
  readonly s2TaintState: S2TaintState;
}

function clampSourceLabel(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= S2_TAINT_MAX_SOURCE_LEN) return trimmed;
  return trimmed.slice(0, S2_TAINT_MAX_SOURCE_LEN).trim();
}

export function normalizeS2TaintSources(
  sources: readonly string[],
  maxSources = S2_TAINT_MAX_SOURCES,
): string[] {
  const limit = Math.max(0, Math.min(S2_TAINT_MAX_SOURCES, Math.floor(maxSources)));
  if (limit === 0 || sources.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of sources) {
    if (typeof raw !== "string") continue;
    const clean = clampSourceLabel(raw);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

/** Bottom element `(public, trusted)` of the Ring-1.5 2D orthogonal taint product lattice. */
export function createCleanS2Taint(): S2TaintState {
  return {
    confidentiality: "public",
    integrity: "trusted",
    sources: [],
  };
}

/**
 * Least upper bound (join) on the 2D orthogonal product lattice:
 *   confidentiality: public < space_private
 *   integrity:       trusted < external_untrusted
 * Preserves simultaneous superposition `(space_private, external_untrusted)` with bounded deduplicated sources (`<= 64`).
 */
export function joinS2Taint(a: S2TaintState, b: S2TaintState): S2TaintState {
  const confidentiality: S2TaintConfidentiality =
    a.confidentiality === "space_private" || b.confidentiality === "space_private"
      ? "space_private"
      : "public";
  const integrity: S2TaintIntegrity =
    a.integrity === "external_untrusted" || b.integrity === "external_untrusted"
      ? "external_untrusted"
      : "trusted";
  const sources = normalizeS2TaintSources([...a.sources, ...b.sources], S2_TAINT_MAX_SOURCES);
  return S2TaintStateSchema.parse({ confidentiality, integrity, sources });
}

/**
 * Sound homomorphism from Ring-1.5 2D product lattice into frozen Ring-1 two-state `TaintLevel`:
 * either `space_private` OR `external_untrusted` folds to `"L_secret"`; only `(public, trusted)` folds to `"L_public"`.
 */
export function foldS2TaintToVmLevel(state: S2TaintState): TaintLevel {
  return state.confidentiality === "space_private" || state.integrity === "external_untrusted"
    ? "L_secret"
    : "L_public";
}

export function isS2TaintSuperposed(state: S2TaintState): boolean {
  return state.confidentiality === "space_private" && state.integrity === "external_untrusted";
}

/**
 * Generates exact kernel taint labels (e.g. `["space_private", "external_untrusted"]`)
 * forwarded to frozen Ring-0 `prepareExternalEffect` to trigger irreversible escalation and `egress_log` auditing.
 */
export function toKernelTaintLabels(state: S2TaintState, extraLabels?: readonly string[]): string[] {
  const labels: string[] = [];
  const seen = new Set<string>();
  const add = (label: string) => {
    const clean = label.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    labels.push(clean);
  };
  if (state.confidentiality === "space_private") add("space_private");
  if (state.integrity === "external_untrusted") add("external_untrusted");
  if (extraLabels) {
    for (const extra of extraLabels) {
      if (typeof extra === "string") add(extra);
    }
  }
  return labels;
}

/**
 * Classifies the 2D taint introduced by reading/consuming a tool's output in the current turn:
 * - Space notes, mounted files, memory, history, and workspace reads -> `confidentiality: "space_private"`.
 * - External web pages, emails, browser/clipper content, and third-party/MCP tools -> `integrity: "external_untrusted"`.
 */
export function classifyS2ToolOutputTaint(toolName: string, meta?: S2ToolTaintMeta): S2TaintState {
  const cleanName = toolName.trim();
  const hasExplicitOverride = meta?.spacePrivate !== undefined || meta?.externalUntrusted !== undefined;
  if (CONTROL_ONLY_TOOLS.has(cleanName) && !hasExplicitOverride) {
    return createCleanS2Taint();
  }

  const descriptor = meta?.descriptor;
  const isMcp = descriptor?.source === "mcp" || cleanName.startsWith("mcp__");
  const isPlugin = descriptor?.source === "plugin";

  const isSpacePrivate =
    meta?.spacePrivate === true ||
    (meta?.spacePrivate !== false &&
      !isMcp &&
      (SPACE_PRIVATE_BUILTIN_TOOLS.has(cleanName) || SPACE_PRIVATE_TOOL_PREFIX_RX.test(cleanName)));

  const isExternalUntrusted =
    meta?.externalUntrusted === true ||
    (meta?.externalUntrusted !== false &&
      (isMcp ||
        isPlugin ||
        meta?.trustTier === "third_party" ||
        meta?.transport === "streamable_http" ||
        EXTERNAL_UNTRUSTED_TOOL_RX.test(cleanName) ||
        (descriptor?.rawToolName ? EXTERNAL_UNTRUSTED_TOOL_RX.test(descriptor.rawToolName) : false)));

  const sources: string[] = [];
  const explicitLabel = meta?.sourceLabel?.trim();
  if (isSpacePrivate) {
    const targetKind =
      typeof meta?.arguments?.targetKind === "string" && meta.arguments.targetKind.trim().length > 0
        ? `:${meta.arguments.targetKind.trim()}`
        : "";
    sources.push(explicitLabel ? `space_private:${explicitLabel}` : `space_private:${cleanName}${targetKind}`);
  }
  if (isExternalUntrusted) {
    const extId = descriptor?.connectorId ? `${descriptor.connectorId}:${descriptor.rawToolName ?? cleanName}` : cleanName;
    sources.push(explicitLabel ? `external_untrusted:${explicitLabel}` : `external_untrusted:${extId}`);
  }

  return S2TaintStateSchema.parse({
    confidentiality: isSpacePrivate ? "space_private" : "public",
    integrity: isExternalUntrusted ? "external_untrusted" : "trusted",
    sources: normalizeS2TaintSources(sources),
  });
}

/**
 * Determines whether invoking `toolName` crosses an external egress or host/cross-boundary write frontier.
 */
export function isS2ExternalOrCrossBoundaryTool(toolName: string, meta?: S2ToolTaintMeta): boolean {
  const cleanName = toolName.trim();
  if (CONTROL_ONLY_TOOLS.has(cleanName)) return false;
  if (meta?.isExternalEgress === true) return true;
  const descriptor = meta?.descriptor;
  if (descriptor?.requiredRight === "Export") return true;
  if (descriptor?.effectClass === "irreversible") return true;
  if (descriptor?.source === "mcp" || cleanName.startsWith("mcp__")) return true;
  if (CROSS_BOUNDARY_WRITE_TOOLS.has(cleanName)) return true;
  if (EXTERNAL_EGRESS_OR_WRITE_TOOL_RX.test(cleanName)) return true;
  if (descriptor?.rawToolName && EXTERNAL_EGRESS_OR_WRITE_TOOL_RX.test(descriptor.rawToolName)) return true;
  return false;
}

/**
 * Pre-effect Ring-1.5 taint gate evaluated before external egress or cross-boundary writes:
 * forces lightweight human confirmation and emits `taintLabels` whenever `integrity === "external_untrusted"`
 * (alone or superposed with `confidentiality === "space_private"`).
 */
export function evaluateS2TaintBeforeEffect(params: {
  readonly taintState: S2TaintState;
  readonly toolName: string;
  readonly meta?: S2ToolTaintMeta;
}): S2TaintGateDecision {
  const taintLabels = toKernelTaintLabels(params.taintState);
  const pcTaint = foldS2TaintToVmLevel(params.taintState);
  const crossBoundary = isS2ExternalOrCrossBoundaryTool(params.toolName, params.meta);
  if (!crossBoundary || params.taintState.integrity !== "external_untrusted") {
    return {
      requiresConfirmation: false,
      reason: "clean",
      pcTaint,
      taintLabels,
      s2TaintState: params.taintState,
    };
  }
  return {
    requiresConfirmation: true,
    reason: isS2TaintSuperposed(params.taintState)
      ? "taint_superposition_egress"
      : "external_untrusted_egress",
    pcTaint,
    taintLabels,
    s2TaintState: params.taintState,
  };
}

/**
 * Reconstructs in-turn 2D taint state from current-turn `toolResult` messages (e.g. across suspension/resume).
 */
export function deriveInitialS2TaintFromHistory(history: readonly S2HistoryMessage[]): S2TaintState {
  let state = createCleanS2Taint();
  for (const msg of history) {
    if (msg.role !== "toolResult" || msg.isCurrentTurn === false || msg.isError === true || !msg.toolName) {
      continue;
    }
    state = joinS2Taint(state, classifyS2ToolOutputTaint(msg.toolName));
  }
  return state;
}
