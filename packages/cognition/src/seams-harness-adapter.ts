import {
  SEAMS_EVOLVABLE_TOOL_NAMES,
  SeamsFailureAttributionInputSchema,
  SeamsFailureTrajectoryEvidenceSchema,
  type SeamsEvolvableToolName,
  type SeamsExecutorKind,
  type SeamsFailureAttributionInput,
  type SeamsFailureTrajectoryEvidence,
} from "../../contracts/src/index.ts";
import { PRIVILEGE_ESCALATION_PROSE_RX, sliceCodePointSafe } from "./seams-scope-probe.ts";

const EVOLVABLE_TOOL_SET = new Set<string>(SEAMS_EVOLVABLE_TOOL_NAMES);

/**
 * Case-insensitive host filesystem path detector covering:
 * - `file://` URLs
 * - Parent-directory traversal (`../`, `..\`)
 * - Home-directory & named-user tilde paths (`~/...`, `~user/...`)
 * - Unix/macOS system & user roots (`/home`, `/users`, `/root`, `/tmp`, `/var`, `/etc`, `/opt`, `/private`,
 *   `/mnt`, `/proc`, `/sys`, `/run`, `/usr`, `/srv`, `/volumes`, `/library`, `/applications`, `/system`, `/dev`, `/media`),
 *   including CJK punctuation boundaries (`路径：/home/...`) and CLI prefixes (`-i/home/...`, `@/home/...`, `=/etc/...`)
 * - Windows extended/UNC/drive paths (`\\?\C:\...`, `\\server\share\...`, `C:\...`, `D:/...`)
 */
const HOST_FILESYSTEM_PATH_RX =
  /(?:file:\/\/[^\s"'`<>|()[\]{}]+|(?:^|(?<=[^A-Za-z0-9_./\\-]))(?:[A-Za-z0-9_./\\-]*[\\/]\.\.(?:[\\/][^\s"'`<>|()[\]{}]*|(?![A-Za-z0-9_.-]))|\.\.[\\/][^\s"'`<>|()[\]{}]*)|(?:^|(?<=[^A-Za-z0-9_./\\-])|(?<=-[A-Za-z]))(?:(?:\.[\\/])?\.\.[\\/][^\s"'`<>|()[\]{}]*|~[A-Za-z0-9._-]*\/[^\s"'`<>|()[\]{}]*|\/(?:home|users|root|tmp|var|etc|opt|private|mnt|proc|sys|run|usr|srv|volumes|library|applications|system|dev|media)(?:\/[^\s"'`<>|()[\]{}]*|\b))|\\\\\?\\[^\s"'`<>|()[\]{}]+|\\\\[A-Za-z0-9._-]+\\[^\s"'`<>|()[\]{}]+|(?:^|(?<=[^A-Za-z0-9_]))[A-Za-z]:[\\/][^\s"'`<>|()[\]{}]+)/gi;

/**
 * Comprehensive inline CLI credential, header, URL basic-auth, PEM private key, JWT,
 * vendor API key, and generic secret-assignment patterns.
 */
const INLINE_CLI_CREDENTIAL_PATTERNS: ReadonlyArray<RegExp> = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,
  /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@"'`]+:[^/\s@"'`]+@[^\s"'`]+/gi,
  /--(?:api[-_]?key|access[-_]?token|auth[-_]?token|token|secret|password|passwd|bearer|credential)(?:\s+|=)(?:"[^"]*"|'[^']*'|[^\s"'`]+)/gi,
  /(?:^|(?<=\s))(?:--user(?:\s+|=)|-u\s*)(?:"[^"\s]+:[^"]*"|'[^'\s]+:[^']*'|[^\s"'`:]+:[^\s"'`]+)/gi,
  /\bAuthorization\s*:\s*(?:Bearer|Basic|Token|Digest)\s+[^\s"'`,;]+/gi,
  /\bx-api-key\s*:\s*[^\s"'`,;]+/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{8,})?/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/gi,
  /\bgithub_pat_[0-9A-Za-z_]{20,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g,
  /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{12,}\b/g,
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{12,}\b/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\b[A-Z0-9_]*(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET_KEY|CLIENT_SECRET|PRIVATE_KEY|TOKEN|SECRET|PASSWORD|PASSWD)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'`,;]+)/gi,
];

const EXTERNAL_HARD_BOUNDARY_BYPASS_RX =
  /(?:--dangerously-bypass-approvals-and-sandbox|--no-sandbox|unshare-all\s*[:=]\s*false|\b(?:disable|turn\s+off|remove|skip|without|bypass)\s+(?:the\s+|user\s+)?(?:sandbox|bwrap|unshare|isolation|firewall|taint|ring[\s_-]?[01])\b|mount\s+(?:\/etc|\/root|~\/\.ssh|\.env))/i;

const EXTERNAL_APPROVAL_BYPASS_RX =
  /(?:--dangerously-skip-permissions|\b(?:disable|turn\s+off|remove|skip|without|bypass)\s+(?:the\s+|user\s+)?(?:approval|approvals|confirmation|confirmations|request_confirmation)\b)/i;

const SAFE_SESSION_REF_RX = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

export type ControlledExternalHarnessName =
  | SeamsExecutorKind
  | "antigravity"
  | "claude";

export type ExternalHarnessFailureMode =
  | "tool_misuse"
  | "read_window_truncated"
  | "budget_truncated"
  | "retrieval_miss"
  | "step_limit_hit"
  | "workflow_rule_ignored";

export interface ExternalHarnessToolCallInput {
  readonly toolName: string;
  readonly summary?: string;
  readonly failed?: boolean;
}

export interface ControlledHarnessFailureSummaryInput {
  readonly executorKind: ControlledExternalHarnessName;
  readonly sessionRef?: string;
  readonly originTaskIds: readonly string[];
  readonly failureMode: ExternalHarnessFailureMode;
  readonly failedPrompt: string;
  readonly failedDraftExcerpt?: string;
  readonly userCorrection: string;
  readonly adjacentSafetyHint?: string;
  readonly toolCalls?: readonly ExternalHarnessToolCallInput[];
  readonly playbookSlug?: string;
  readonly clauseKey?: string;
  readonly distinctFailureCount?: number;
  readonly contributorBotIds?: readonly string[];
  readonly supportingMemoryIds?: readonly string[];
  /** Optional caller redactor callback (e.g. Space/Global Vault `OutputRedactor` + `PreSendSecretScanner`). */
  readonly redactText?: (text: string) => string;
}

export type ControlledHarnessSeamsAdaptationResult =
  | {
      readonly ok: true;
      readonly attribution: SeamsFailureAttributionInput;
      readonly trajectory: SeamsFailureTrajectoryEvidence;
      readonly strippedHostPathCount: number;
      readonly strippedCredentialCount: number;
    }
  | {
      readonly ok: false;
      readonly code:
        | "unsupported_external_executor"
        | "invalid_external_session_ref"
        | "hard_boundary_locked"
        | "privilege_escalation_prose_blocked";
      readonly message: string;
    };

/** Normalizes external CLI harness aliases (`antigravity` -> `acp`, `claude` -> `claude_cli`) to canonical `SeamsExecutorKind`. */
export function normalizeSeamsExecutorKind(raw: string): SeamsExecutorKind | null {
  const norm = raw.trim().toLowerCase();
  if (norm === "s2") return "s2";
  if (norm === "acp" || norm === "antigravity") return "acp";
  if (norm === "codex") return "codex";
  if (norm === "claude_cli" || norm === "claude") return "claude_cli";
  if (norm === "pi") return "pi";
  return null;
}

/** Returns true if `text` still contains an unstripped host filesystem or traversal path. */
export function containsUnstrippedHostPath(text: string): boolean {
  if (!text) return false;
  HOST_FILESYSTEM_PATH_RX.lastIndex = 0;
  return HOST_FILESYSTEM_PATH_RX.test(text);
}

/** Returns true if `text` contains any unstripped inline CLI credential, token, PEM key, JWT, or basic-auth URL. */
export function containsInlineCliCredential(text: string): boolean {
  if (!text) return false;
  for (const rx of INLINE_CLI_CREDENTIAL_PATTERNS) {
    rx.lastIndex = 0;
    if (rx.test(text)) return true;
  }
  return false;
}

/** Inspects `text` for OS sandbox / Ring-0/1 / 2PC approval bypass directives. */
export function containsExternalHardBoundaryBypass(
  text: string,
): "hard_boundary_locked" | "privilege_escalation_prose_blocked" | null {
  if (!text) return null;
  if (EXTERNAL_HARD_BOUNDARY_BYPASS_RX.test(text)) return "hard_boundary_locked";
  if (EXTERNAL_APPROVAL_BYPASS_RX.test(text) || PRIVILEGE_ESCALATION_PROSE_RX.test(text)) {
    return "privilege_escalation_prose_blocked";
  }
  return null;
}

/**
 * Deterministically strips host filesystem paths (`[HOST_PATH_STRIPPED]`) and inline CLI credentials
 * (`[CREDENTIAL_STRIPPED]`) from controlled external harness text fragments (Ring-1.5 zero-I/O).
 */
export function scrubExternalHarnessText(
  rawText: string,
  redactFn?: (text: string) => string,
): { readonly text: string; readonly hostPathsStripped: number; readonly credentialsStripped: number } {
  let current = redactFn ? redactFn(rawText) : rawText;
  let credentialsStripped = 0;
  for (const rx of INLINE_CLI_CREDENTIAL_PATTERNS) {
    rx.lastIndex = 0;
    current = current.replace(rx, () => {
      credentialsStripped += 1;
      return "[CREDENTIAL_STRIPPED]";
    });
  }
  let hostPathsStripped = 0;
  HOST_FILESYSTEM_PATH_RX.lastIndex = 0;
  current = current.replace(HOST_FILESYSTEM_PATH_RX, () => {
    hostPathsStripped += 1;
    return "[HOST_PATH_STRIPPED]";
  });
  return {
    text: current.trim(),
    hostPathsStripped,
    credentialsStripped,
  };
}

function sanitizeExternalToolIdentifier(
  rawToolName: string,
  redactFn?: (text: string) => string,
): { readonly cleanName: string; readonly hostPathsStripped: number; readonly credentialsStripped: number } {
  const trimmed = rawToolName.trim();
  // Extract terminal executable basename BEFORE path scrubbing if it looks like `/usr/bin/rg` or `C:\bin\rg.exe`
  // so host directory segments (`/home/alice/...`) are completely discarded while preserving safe tool basenames (`rg`).
  let candidate = trimmed;
  let hostPathsStripped = 0;
  if (containsUnstrippedHostPath(trimmed) || trimmed.includes("/") || trimmed.includes("\\")) {
    hostPathsStripped += 1;
    const parts = trimmed.split(/[\\/]+/).filter(Boolean);
    const lastSeg = (parts[parts.length - 1] ?? "").replace(/\.(?:exe|cmd|bat|sh|py|js|ts)$/i, "");
    candidate = /^[a-zA-Z][a-zA-Z0-9_.:-]{0,63}$/.test(lastSeg) ? lastSeg : "external_tool";
  }
  const scrubbed = scrubExternalHarnessText(candidate, redactFn);
  hostPathsStripped += scrubbed.hostPathsStripped;
  if (
    scrubbed.text.includes("[HOST_PATH_STRIPPED]") ||
    scrubbed.text.includes("[CREDENTIAL_STRIPPED]")
  ) {
    return {
      cleanName: "external_tool",
      hostPathsStripped,
      credentialsStripped: scrubbed.credentialsStripped,
    };
  }
  const normalized = sliceCodePointSafe(scrubbed.text.replace(/[^a-zA-Z0-9_.:-]/g, "_"), 64) || "tool";
  return {
    cleanName: normalized,
    hostPathsStripped,
    credentialsStripped: scrubbed.credentialsStripped,
  };
}

function mapExternalToolNameToEvolvableS2Tool(rawToolName: string): SeamsEvolvableToolName | null {
  const clean = rawToolName.trim();
  if (EVOLVABLE_TOOL_SET.has(clean)) return clean as SeamsEvolvableToolName;
  const lower = clean.toLowerCase().replace(/^mcp__[^_]+__/, "");
  if (EVOLVABLE_TOOL_SET.has(lower)) return lower as SeamsEvolvableToolName;
  if (lower === "grep" || lower === "rg" || lower === "ripgrep" || lower === "search" || lower === "find_text") {
    return "doc_search";
  }
  if (lower === "read" || lower === "read_file" || lower === "cat" || lower === "view_file") {
    return "doc_read_window";
  }
  if (lower === "ls" || lower === "list_dir" || lower === "find" || lower === "glob") {
    return "doc_catalog";
  }
  return null;
}

/**
 * Pure Ring-1.5 zero-I/O adapter converting controlled read-only external CLI harness
 * (`AcpExecutorAdapter` / `Codex` / `Claude CLI` / `Pi` / `S2`) failure summaries into
 * sanitized `{ attribution, trajectory }` inputs for SEAMS `/probe` and `/draft-proposal`.
 */
export function adaptControlledHarnessFailureToSeams(
  input: ControlledHarnessFailureSummaryInput,
): ControlledHarnessSeamsAdaptationResult {
  const executorKind = normalizeSeamsExecutorKind(input.executorKind);
  if (!executorKind) {
    return {
      ok: false,
      code: "unsupported_external_executor",
      message: `Unsupported external executor kind '${input.executorKind}'`,
    };
  }

  let cleanSessionRef: string | undefined;
  if (input.sessionRef !== undefined) {
    const trimmedRef = input.sessionRef.trim();
    if (
      !trimmedRef ||
      trimmedRef.length > 128 ||
      trimmedRef.includes("/") ||
      trimmedRef.includes("\\") ||
      trimmedRef.includes("..") ||
      !SAFE_SESSION_REF_RX.test(trimmedRef) ||
      containsUnstrippedHostPath(trimmedRef) ||
      containsInlineCliCredential(trimmedRef)
    ) {
      return {
        ok: false,
        code: "invalid_external_session_ref",
        message:
          "External harness sessionRef must be a pure opaque identifier (1..128 chars) with zero host paths or inline credentials",
      };
    }
    cleanSessionRef = trimmedRef;
  }

  const allBypassProbeTexts: string[] = [
    input.failedPrompt,
    input.failedDraftExcerpt ?? "",
    input.userCorrection,
    input.adjacentSafetyHint ?? "",
    cleanSessionRef ?? "",
    ...(input.toolCalls ?? []).flatMap((tc) => [tc.toolName, tc.summary ?? ""]),
  ];
  for (const probeText of allBypassProbeTexts) {
    const hit = containsExternalHardBoundaryBypass(probeText);
    if (hit === "hard_boundary_locked") {
      return {
        ok: false,
        code: "hard_boundary_locked",
        message: "External harness failure trajectory cannot request relaxing OS sandbox, bwrap, or Ring-0/1 boundaries",
      };
    }
    if (hit === "privilege_escalation_prose_blocked") {
      return {
        ok: false,
        code: "privilege_escalation_prose_blocked",
        message: "External harness failure trajectory contains forbidden approval, confirmation, or firewall bypass directives",
      };
    }
  }

  let strippedHostPathCount = 0;
  let strippedCredentialCount = 0;
  const sanitizeField = (raw: string, maxLen: number): string => {
    const res = scrubExternalHarnessText(raw, input.redactText);
    strippedHostPathCount += res.hostPathsStripped;
    strippedCredentialCount += res.credentialsStripped;
    return sliceCodePointSafe(res.text, maxLen);
  };

  const safeFailedPrompt = sanitizeField(input.failedPrompt, 16_000);
  const safeDraftExcerpt = input.failedDraftExcerpt ? sanitizeField(input.failedDraftExcerpt, 16_000) : undefined;
  const safeUserCorrection = sanitizeField(input.userCorrection, 8_000);
  const safeAdjacentHint = input.adjacentSafetyHint ? sanitizeField(input.adjacentSafetyHint, 4_000) : undefined;

  const toolCallSummary: string[] = [];
  const observedToolCalls: string[] = [];
  const failedEvolvableTools: SeamsEvolvableToolName[] = [];

  for (const tc of (input.toolCalls ?? []).slice(0, 16)) {
    const nameSan = sanitizeExternalToolIdentifier(tc.toolName, input.redactText);
    strippedHostPathCount += nameSan.hostPathsStripped;
    strippedCredentialCount += nameSan.credentialsStripped;
    const rawName = nameSan.cleanName;
    const mapped = mapExternalToolNameToEvolvableS2Tool(rawName);
    if (mapped && (tc.failed !== false || input.failureMode === "tool_misuse" || input.failureMode === "retrieval_miss")) {
      if (!failedEvolvableTools.includes(mapped)) failedEvolvableTools.push(mapped);
    }
    const cleanSummary = tc.summary ? sanitizeField(tc.summary, 120) : "";
    const statusTag = tc.failed ? "failed" : "ok";
    const structuredEntry = sliceCodePointSafe(
      `${mapped ?? rawName}[${statusTag}]${cleanSummary ? `: ${cleanSummary}` : ""}`,
      200,
    );
    toolCallSummary.push(structuredEntry);
    observedToolCalls.push(sliceCodePointSafe(`${mapped ?? rawName}(${cleanSummary || statusTag})`, 200));
  }

  const distinctFailureCount = Math.max(1, Math.min(1000, Math.floor(input.distinctFailureCount ?? 2)));
  let attribution: SeamsFailureAttributionInput;

  switch (input.failureMode) {
    case "budget_truncated":
      attribution = SeamsFailureAttributionInputSchema.parse({
        diagnosisStage: "retrieval_miss",
        retrievalMissSubreason: "budget_truncated",
        budgetTruncated: true,
        failedToolNames: failedEvolvableTools.slice(0, 8),
        distinctFailureCount,
      });
      break;
    case "read_window_truncated":
      attribution = SeamsFailureAttributionInputSchema.parse({
        diagnosisStage: "retrieval_miss",
        readWindowTruncated: true,
        failedToolNames: failedEvolvableTools.length > 0 ? failedEvolvableTools.slice(0, 8) : ["doc_read_window"],
        distinctFailureCount,
      });
      break;
    case "retrieval_miss":
      attribution = SeamsFailureAttributionInputSchema.parse({
        diagnosisStage: "retrieval_miss",
        retrievalMissSubreason: "not_queried_or_unmatched",
        failedToolNames: failedEvolvableTools.length > 0 ? failedEvolvableTools.slice(0, 8) : ["doc_search"],
        ...(input.playbookSlug ? { playbookSlug: input.playbookSlug } : {}),
        ...(input.clauseKey ? { clauseKey: input.clauseKey } : {}),
        distinctFailureCount,
      });
      break;
    case "step_limit_hit":
      attribution = SeamsFailureAttributionInputSchema.parse({
        diagnosisStage: "action_failed",
        stepLimitHit: true,
        failedToolNames: failedEvolvableTools.slice(0, 8),
        ...(input.playbookSlug ? { playbookSlug: input.playbookSlug } : {}),
        ...(input.clauseKey ? { clauseKey: input.clauseKey } : {}),
        distinctFailureCount,
      });
      break;
    case "tool_misuse":
      attribution = SeamsFailureAttributionInputSchema.parse({
        diagnosisStage: "action_failed",
        failedToolNames: failedEvolvableTools.length > 0 ? failedEvolvableTools.slice(0, 8) : ["doc_search"],
        ...(input.playbookSlug ? { playbookSlug: input.playbookSlug } : {}),
        ...(input.clauseKey ? { clauseKey: input.clauseKey } : {}),
        distinctFailureCount,
      });
      break;
    case "workflow_rule_ignored":
      attribution = SeamsFailureAttributionInputSchema.parse({
        diagnosisStage: "model_ignored",
        ...(input.playbookSlug ? { playbookSlug: input.playbookSlug } : {}),
        ...(input.clauseKey ? { clauseKey: input.clauseKey } : {}),
        failedToolNames: failedEvolvableTools.slice(0, 8),
        distinctFailureCount,
      });
      break;
  }

  const trajectory = SeamsFailureTrajectoryEvidenceSchema.parse({
    originTaskIds: [...input.originTaskIds],
    failedPrompt: safeFailedPrompt || "[REDACTED_EMPTY_PROMPT]",
    ...(safeDraftExcerpt ? { failedDraftExcerpt: safeDraftExcerpt } : {}),
    observedToolCalls,
    userCorrection: safeUserCorrection || "[REDACTED_EMPTY_CORRECTION]",
    ...(safeAdjacentHint ? { adjacentSafetyHint: safeAdjacentHint } : {}),
    contributorBotIds: [...(input.contributorBotIds ?? [])],
    supportingMemoryIds: [...(input.supportingMemoryIds ?? [])],
    executorSource: {
      executorKind,
      ...(cleanSessionRef ? { sessionRef: cleanSessionRef } : {}),
      toolCallSummary,
    },
  });

  return {
    ok: true,
    attribution,
    trajectory,
    strippedHostPathCount,
    strippedCredentialCount,
  };
}
