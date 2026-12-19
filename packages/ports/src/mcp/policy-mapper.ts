import crypto from "node:crypto";
import type { BotCapPreset, EffectClassContract, McpToolPolicy, McpTransport, McpTrustTier } from "../../../contracts/src/index.ts";

export interface McpToolAnnotationsHint {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpPolicyDecision {
  allowed: boolean;
  effectClass: EffectClassContract;
  requires2PC: boolean;
  reason: string;
}

/**
 * Untrusted `ToolAnnotations` + `trustTier` -> fail-closed Ring-0 `EffectClass` mapper (`<= 100 LOC` glue).
 * - Any tool lacking explicit `readOnlyHint === true && destructiveHint !== true` defaults strictly to `irreversible`.
 * - ALL `streamable_http` calls (regardless of `trustTier`) and all `third_party` connectors are ALWAYS bounded by
 *   `capCeiling.allowExternalEgress`; `third_party` fails closed under `confirm_writes` unless in `allowedTools`.
 */
export function classifyMcpToolCall(params: {
  toolName: string;
  annotations?: McpToolAnnotationsHint;
  transport?: McpTransport;
  trustTier: McpTrustTier;
  toolPolicy: McpToolPolicy;
  allowedTools: readonly string[];
  capCeiling?: BotCapPreset;
}): McpPolicyDecision {
  const { toolName, annotations, transport, trustTier, toolPolicy, allowedTools, capCeiling } = params;
  const inAllowlist = allowedTools.includes(toolName);
  if (toolPolicy === "allowlist" && !inAllowlist) {
    return { allowed: false, effectClass: "irreversible", requires2PC: true, reason: "ToolNotInAllowlist" };
  }
  if (capCeiling && !capCeiling.allowExternalEgress && (transport === "streamable_http" || trustTier === "third_party")) {
    return { allowed: false, effectClass: "irreversible", requires2PC: true, reason: "CapCeilingDenied:allowExternalEgress" };
  }
  const declaredReadOnly = annotations?.readOnlyHint === true && annotations?.destructiveHint !== true;
  if (!declaredReadOnly) {
    if (toolPolicy === "read_only") {
      return { allowed: false, effectClass: "irreversible", requires2PC: true, reason: "ReadOnlyPolicyDenied" };
    }
    return { allowed: true, effectClass: "irreversible", requires2PC: true, reason: "UnannotatedOrWriteToolRequires2PC" };
  }
  if (trustTier === "third_party" && toolPolicy === "confirm_writes" && !inAllowlist) {
    return { allowed: true, effectClass: "irreversible", requires2PC: true, reason: "ThirdPartyConfirmWritesFailClosed" };
  }
  return { allowed: true, effectClass: "pure_read", requires2PC: false, reason: "VerifiedReadOnlyTool" };
}

function canonicalizeValue(val: unknown): unknown {
  if (val === null || typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map(canonicalizeValue);
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(val as Record<string, unknown>).sort()) {
    out[k] = canonicalizeValue((val as Record<string, unknown>)[k]);
  }
  return out;
}

export function computeMcpArgsWitnessSha256(params: {
  connectorId: string;
  spaceId: string;
  toolName: string;
  args: Record<string, unknown>;
  targetDigest: string;
}): string {
  const canonical = JSON.stringify({
    connectorId: params.connectorId,
    spaceId: params.spaceId,
    toolName: params.toolName,
    args: canonicalizeValue(params.args),
    targetDigest: params.targetDigest,
  });
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}
