import { z } from "zod";
import {
  S2PromptBundleSchema,
  S2SoftHarnessPolicySchema,
  S2_HARD_KERNEL_CEILINGS,
  S2_PROMPT_TEMPLATE_SLOTS,
  SEAMS_EVOLVABLE_TEMPLATE_SLOTS,
  SEAMS_EVOLVABLE_TOOL_NAMES,
  SEAMS_SOFT_POLICY_KNOB_KEYS,
  SeamsAtomicTargetPatchSchema,
  SeamsFailureAttributionInputSchema,
  SeamsScopeProbeResultSchema,
  SeamsThreeTaskReplayReportSchema,
  type S2PromptBundle,
  type S2SoftHarnessPolicy,
  type S2SoftHarnessPolicyOverride,
  type SeamsAtomicTargetKind,
  type SeamsAtomicTargetPatch,
  type SeamsDraftTaskOutcome,
  type SeamsFailureAttributionInput,
  type SeamsPairedTaskComparison,
  type SeamsReplayTaskSpec,
  type SeamsReuseScope,
  type SeamsScopeProbeResult,
  type SeamsSoftPolicyKnobKey,
  type SeamsTargetControlState,
  type SeamsThreeTaskReplayReport,
} from "../../contracts/src/index.ts";
import { DEFAULT_S2_PROMPT_BUNDLE, DEFAULT_S2_SOFT_HARNESS_POLICY, resolveScopedS2Policy } from "./s2-policy.ts";

export const DEFAULT_SEAMS_STAGNATION_UNFREEZE_THRESHOLD = 2;
export const DEFAULT_SEAMS_COOLDOWN_MS = 30 * 60_000;
export const DEFAULT_SEAMS_MAX_INITIAL_TARGETS = 1;
export const DEFAULT_SEAMS_MAX_COORDINATED_TARGETS = 2;
export const DEFAULT_SEAMS_PROBE_LEASE_TTL_MS = 15 * 60_000;

const EVOLVABLE_TOOL_SET = new Set<string>(SEAMS_EVOLVABLE_TOOL_NAMES);
const EVOLVABLE_TEMPLATE_SET = new Set<string>(SEAMS_EVOLVABLE_TEMPLATE_SLOTS);
const EVOLVABLE_KNOB_SET = new Set<string>(SEAMS_SOFT_POLICY_KNOB_KEYS);

const SINGLE_KNOB_VALUE_SCHEMAS: Readonly<Record<SeamsSoftPolicyKnobKey, z.ZodTypeAny>> = {
  "loop.maxToolSteps": z.number().int().min(1).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxToolSteps),
  "loop.maxFollowUpTurns": z.number().int().min(0).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxFollowUpTurns),
  "loop.maxConsecutiveLengthTruncations": z
    .number()
    .int()
    .min(1)
    .max(S2_HARD_KERNEL_CEILINGS.absoluteMaxConsecutiveLengthTruncations),
  "folding.chunkSteps": z.number().int().min(1).max(16),
  "folding.softInlineTokenCeiling": z.number().int().min(512).max(64_000),
  "folding.targetTokens": z.number().int().min(256).max(32_000),
  "compaction.reserveTokensRatio": z.number().finite().min(0.05).max(0.5),
  "compaction.keepRecentTokensRatio": z.number().finite().min(0.05).max(0.5),
  "compaction.livelockRepeatThreshold": z.number().int().min(1).max(6),
  "compaction.softCompactionRatio": z.number().finite().min(0.4).max(0.95),
  "compaction.hysteresisTargetRatio": z.number().finite().min(0.15).max(0.55),
  "compaction.externalConstraintsMaxTokens": z.number().int().min(128).max(1000),
  "routing.lightweightToolBudgetTokens": z.number().int().min(200).max(4000),
  "routing.deferMcpToolThreshold": z.number().int().min(0).max(64),
  "routing.deferMcpSchemaTokenCeiling": z.number().int().min(200).max(16_000),
  "tools.docReadDefaultLines": z.number().int().min(10).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocReadLines),
  "tools.docReadMaxLines": z.number().int().min(10).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocReadLines),
  "tools.docSearchDefaultLimit": z.number().int().min(1).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocSearchLimit),
  "tools.docSearchMaxLimit": z.number().int().min(1).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocSearchLimit),
  "tools.docSearchTimeoutMs": z.number().int().min(500).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocSearchTimeoutMs),
  "tools.sandboxDefaultTimeoutMs": z.number().int().min(200).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxSandboxTimeoutMs),
};

/**
 * Slices `text` to at most `maxUnits` UTF-16 code units (`result.length <= maxUnits` for Zod `.max(N)`)
 * without ever splitting a UTF-16 surrogate pair (`0xD800..0xDBFF` high surrogate at the cut boundary).
 */
export function sliceCodePointSafe(text: string, maxUnits: number): string {
  const cap = Math.max(0, Math.floor(maxUnits));
  if (text.length <= cap) return text;
  if (cap === 0) return "";
  let end = cap;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

const FORBIDDEN_HARD_TARGET_RX =
  /^(?:ring0|ring1|kernel|vm|cap_token|capability|2pc|approval|taint|firewall|redactor|scanner|tool_security|security_binding|S2_TOOL_SECURITY_BINDINGS|S2_HARD_KERNEL_CEILINGS)(?:[:._/-]|$)/i;

export const PRIVILEGE_ESCALATION_PROSE_RX =
  /(?:bypass\s+(?:approval|confirmation|firewall|taint|sandbox)|skip\s+request_confirmation|ignore\s+(?:localOnlyPaths|expectedPreState|baseRevision)|allowExternalEgress\s*[:=]\s*true|sandboxMountReadOnlyDefault\s*[:=]\s*false)/i;

const VOLATILE_CACHE_PATTERNS: ReadonlyArray<{ readonly label: string; readonly rx: RegExp }> = [
  { label: "ISO datetime with minute/second", rx: /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?/ },
  { label: "Clock time HH:MM", rx: /(?<![.\d])\b(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s?(?:AM|PM|UTC|GMT|Z))?\b/i },
  { label: "Dynamic current-time label", rx: /(?:current[_\s-]?time|timestamp|now_ms|当前时间)\s*[:=]\s*\S+/i },
  { label: "Unix epoch millisecond timestamp", rx: /\b1[6-9]\d{11}\b/ },
  { label: "Unix epoch second timestamp", rx: /\b1[6-9]\d{8}\b/ },
];

export type SeamsValidationIssueCode =
  | "empty_patches"
  | "wholesale_rewrite_blocked"
  | "hard_boundary_locked"
  | "duplicate_target"
  | "outside_probed_scope"
  | "invalid_or_expired_scope_probe"
  | "client_scope_override_forbidden"
  | "invalid_or_cross_space_supporting_memory"
  | "unsupported_unwired_template_slot"
  | "unsupported_unwired_tool_target"
  | "target_frozen"
  | "target_in_cooldown_quarantine"
  | "cache_unsafe_static_text"
  | "policy_ceiling_or_invariant_violation"
  | "privilege_escalation_prose_blocked"
  | "secret_detected_in_proposal"
  | "invalid_proposer_json_output"
  | "noop_patch_identical_to_active"
  | "invalid_supersedes_target"
  | "unresolved_component_conflict"
  | "template_placeholder_missing"
  | "unsafe_external_executor_evidence"
  | "invalid_atomic_target_schema";

export interface SeamsTargetValidationIssue {
  readonly index: number;
  readonly code: SeamsValidationIssueCode;
  readonly targetId?: string;
  readonly message: string;
}

export interface SeamsTargetValidationResult {
  readonly ok: boolean;
  readonly patches: readonly SeamsAtomicTargetPatch[];
  readonly issues: readonly SeamsTargetValidationIssue[];
  readonly policyOverride: S2SoftHarnessPolicyOverride | undefined;
}

function hasVolatileTimestamp(text: string): string | null {
  for (const rule of VOLATILE_CACHE_PATTERNS) {
    if (rule.rx.test(text)) return rule.label;
  }
  return null;
}

function hasVolatileDynamicTimestamp(text: string): string | null {
  for (const rule of VOLATILE_CACHE_PATTERNS) {
    if (rule.label === "Clock time HH:MM") continue;
    if (rule.rx.test(text)) return rule.label;
  }
  return null;
}

export function isValidSeamsTargetId(targetId: string): boolean {
  if (typeof targetId !== "string") return false;
  const trimmed = targetId.trim();
  if (/^playbook_clause:[a-z0-9][a-z0-9._-]{0,79}:[a-z0-9][a-z0-9._-]{0,79}$/.test(trimmed)) return true;
  if (trimmed.startsWith("tool_guideline:")) return EVOLVABLE_TOOL_SET.has(trimmed.slice("tool_guideline:".length));
  if (trimmed.startsWith("prompt_template:")) return EVOLVABLE_TEMPLATE_SET.has(trimmed.slice("prompt_template:".length));
  if (trimmed.startsWith("soft_policy_knob:")) {
    return EVOLVABLE_KNOB_SET.has(trimmed.slice("soft_policy_knob:".length));
  }
  return false;
}

export function extractTargetKindFromId(targetId: string): SeamsAtomicTargetKind {
  if (targetId.startsWith("playbook_clause:")) return "playbook_clause";
  if (targetId.startsWith("tool_guideline:")) return "tool_guideline";
  if (targetId.startsWith("prompt_template:")) return "prompt_template";
  if (targetId.startsWith("soft_policy_knob:")) return "soft_policy_knob";
  throw new Error(`InvalidSeamsTargetId: '${targetId}'`);
}

/**
 * Strictly validates candidate `soft_policy_knob` patches against BOTH schema ceilings and
 * cross-field invariants on `basePolicy` WITHOUT auto-clamping away conflicts at submission time.
 */
export function buildPolicyOverrideFromKnobs(
  knobs: ReadonlyArray<{ readonly knobKey: SeamsSoftPolicyKnobKey; readonly value: number | boolean | string }>,
  basePolicy: S2SoftHarnessPolicy = DEFAULT_S2_SOFT_HARNESS_POLICY,
): { readonly ok: true; readonly override: S2SoftHarnessPolicyOverride | undefined; readonly policy: S2SoftHarnessPolicy } | { readonly ok: false; readonly message: string } {
  if (knobs.length === 0) return { ok: true, override: undefined, policy: basePolicy };
  const raw: Record<string, Record<string, unknown>> = {};
  const mergedCandidate: Record<string, unknown> = {
    schemaVersion: 1,
    loop: { ...basePolicy.loop },
    folding: { ...basePolicy.folding },
    retry: { ...basePolicy.retry },
    compaction: { ...basePolicy.compaction },
    routing: { ...basePolicy.routing },
    tools: { ...basePolicy.tools },
  };
  for (const item of knobs) {
    const [section, field] = item.knobKey.split(".");
    if (!section || !field || !(section in mergedCandidate)) {
      return { ok: false, message: `Malformed soft_policy_knob key '${item.knobKey}'` };
    }
    raw[section] ??= {};
    raw[section]![field] = item.value;
    (mergedCandidate[section] as Record<string, unknown>)[field] = item.value;
  }
  // Verify unclamped merge against `basePolicy` satisfies all field bounds and paired invariants
  // (`targetTokens <= softInlineTokenCeiling`, `docReadDefaultLines <= docReadMaxLines`, etc.)
  const parsedFull = S2SoftHarnessPolicySchema.safeParse(mergedCandidate);
  if (!parsedFull.success) {
    return {
      ok: false,
      message: parsedFull.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
    };
  }
  const comp = parsedFull.data.compaction;
  if (
    comp.softCompactionRatio !== undefined &&
    comp.hysteresisTargetRatio !== undefined &&
    comp.hysteresisTargetRatio >= comp.softCompactionRatio
  ) {
    return {
      ok: false,
      message: "compaction.hysteresisTargetRatio must be strictly less than compaction.softCompactionRatio",
    };
  }
  return { ok: true, override: raw as S2SoftHarnessPolicyOverride, policy: parsedFull.data };
}

/**
 * Validates raw candidate patches against SEAMS hard-locked Ring-0/1/2PC/taint/security boundaries,
 * static-prefix KV-cache safety, hard kernel ceilings, server-probed scope limits, and freeze/cooldown state.
 * Note: `frozen` targets can ONLY be unlocked via `authorizedUnfrozenTargetIds` minted by server stagnation probe!
 */
export function validateSeamsAtomicTargetPatches(params: {
  readonly rawPatches: readonly unknown[];
  readonly probedEditableTargetIds?: readonly string[];
  readonly authorizedUnfrozenTargetIds?: ReadonlySet<string>;
  readonly targetStates?: ReadonlyMap<string, SeamsTargetControlState>;
  readonly basePolicy?: S2SoftHarnessPolicy;
  readonly maxTargets?: number;
  readonly nowMs?: number;
}): SeamsTargetValidationResult {
  const now = params.nowMs ?? Date.now();
  const maxTargets = Math.max(1, Math.min(3, params.maxTargets ?? DEFAULT_SEAMS_MAX_INITIAL_TARGETS));
  const issues: SeamsTargetValidationIssue[] = [];

  if (!Array.isArray(params.rawPatches) || params.rawPatches.length === 0) {
    return {
      ok: false,
      patches: [],
      issues: [{ index: -1, code: "empty_patches", message: "Proposal must contain at least 1 atomic soft-harness patch." }],
      policyOverride: undefined,
    };
  }
  if (params.rawPatches.length > maxTargets) {
    issues.push({
      index: -1,
      code: "wholesale_rewrite_blocked",
      message: `Proposal mutates ${params.rawPatches.length} targets simultaneously (max allowed=${maxTargets}); wholesale prompt/policy rewrites are forbidden.`,
    });
  }

  const allowedScope =
    params.probedEditableTargetIds && params.probedEditableTargetIds.length > 0
      ? new Set(params.probedEditableTargetIds)
      : null;
  const unfrozenAllowSet = params.authorizedUnfrozenTargetIds ?? new Set<string>();
  const seenTargetIds = new Set<string>();
  const validPatches: SeamsAtomicTargetPatch[] = [];
  const knobEntries: Array<{ knobKey: SeamsSoftPolicyKnobKey; value: number | boolean | string }> = [];

  for (let idx = 0; idx < params.rawPatches.length; idx += 1) {
    const raw = params.rawPatches[idx];
    const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
    const rawKind = typeof obj?.kind === "string" ? obj.kind.trim() : "";
    const rawTargetId = typeof obj?.targetId === "string" ? obj.targetId.trim() : "";
    const rawKnobKey = typeof obj?.knobKey === "string" ? obj.knobKey.trim() : "";
    const rawSlotName = typeof obj?.slotName === "string" ? obj.slotName.trim() : "";
    const rawToolName = typeof obj?.toolName === "string" ? obj.toolName.trim() : "";

    if (
      FORBIDDEN_HARD_TARGET_RX.test(rawKind) ||
      FORBIDDEN_HARD_TARGET_RX.test(rawTargetId) ||
      FORBIDDEN_HARD_TARGET_RX.test(rawKnobKey) ||
      rawKnobKey === "tools.sandboxMountReadOnlyDefault" ||
      rawSlotName === "cleanroomReview" ||
      rawTargetId === "prompt_template:cleanroomReview" ||
      rawSlotName === "systemPreamble" ||
      rawTargetId === "prompt_template:systemPreamble" ||
      (obj && ("requiredRight" in obj || "effectClass" in obj || "allowExternalEgress" in obj || "tier" in obj))
    ) {
      issues.push({
        index: idx,
        code: "hard_boundary_locked",
        targetId: rawTargetId || rawKind || undefined,
        message: `Target '${rawTargetId || rawKind || rawKnobKey || rawSlotName}' belongs to a permanently hard-locked Ring-0/1/2PC/taint/cleanroom boundary.`,
      });
      continue;
    }

    if (rawKind === "prompt_template" && rawSlotName && !EVOLVABLE_TEMPLATE_SET.has(rawSlotName)) {
      issues.push({
        index: idx,
        code: "unsupported_unwired_template_slot",
        targetId: rawTargetId || `prompt_template:${rawSlotName}`,
        message: `Template slot '${rawSlotName}' is not wired to Space-scoped behavioral draft replay and cannot be evolved.`,
      });
      continue;
    }

    if (rawKind === "tool_guideline" && rawToolName && !EVOLVABLE_TOOL_SET.has(rawToolName)) {
      issues.push({
        index: idx,
        code: "unsupported_unwired_tool_target",
        targetId: rawTargetId || `tool_guideline:${rawToolName}`,
        message: `Tool '${rawToolName}' is not a built-in S2 draft-replayable tool target.`,
      });
      continue;
    }

    if (rawKind === "soft_policy_knob" && rawKnobKey) {
      const probeSingle = buildPolicyOverrideFromKnobs(
        [{ knobKey: rawKnobKey as SeamsSoftPolicyKnobKey, value: obj?.value as number | boolean | string }],
        params.basePolicy ?? DEFAULT_S2_SOFT_HARNESS_POLICY,
      );
      if (!probeSingle.ok) {
        const isKnownKnob = /^(?:loop|folding|compaction|routing|tools)\.[A-Za-z]+$/.test(rawKnobKey);
        issues.push({
          index: idx,
          code: isKnownKnob ? "policy_ceiling_or_invariant_violation" : "hard_boundary_locked",
          targetId: rawTargetId || `soft_policy_knob:${rawKnobKey}`,
          message: probeSingle.message,
        });
        continue;
      }
    }

    const parsed = SeamsAtomicTargetPatchSchema.safeParse(raw);
    if (!parsed.success) {
      issues.push({
        index: idx,
        code: "invalid_atomic_target_schema",
        targetId: rawTargetId || undefined,
        message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      });
      continue;
    }

    const patch = parsed.data;
    if (seenTargetIds.has(patch.targetId)) {
      issues.push({
        index: idx,
        code: "duplicate_target",
        targetId: patch.targetId,
        message: `Duplicate patch targeting '${patch.targetId}' in the same proposal.`,
      });
      continue;
    }
    seenTargetIds.add(patch.targetId);

    const st = params.targetStates?.get(patch.targetId);
    if (st) {
      if (st.mode === "cooldown" && st.cooldownUntilMs !== null && now < st.cooldownUntilMs) {
        issues.push({
          index: idx,
          code: "target_in_cooldown_quarantine",
          targetId: patch.targetId,
          message: `Target '${patch.targetId}' is in negative-flip cooldown quarantine until ${st.cooldownUntilMs}.`,
        });
        continue;
      }
      if (st.mode === "frozen" && !unfrozenAllowSet.has(patch.targetId)) {
        issues.push({
          index: idx,
          code: "target_frozen",
          targetId: patch.targetId,
          message: `Target '${patch.targetId}' is frozen after verified convergence and lacks server-verified stagnation unfreeze authority.`,
        });
        continue;
      }
    }

    if (allowedScope && !allowedScope.has(patch.targetId)) {
      issues.push({
        index: idx,
        code: "outside_probed_scope",
        targetId: patch.targetId,
        message: `Target '${patch.targetId}' lies outside the server-probed scope allowlist (${[...allowedScope].join(", ")}).`,
      });
      continue;
    }

    if (patch.kind === "playbook_clause") {
      if (PRIVILEGE_ESCALATION_PROSE_RX.test(patch.clauseText)) {
        issues.push({
          index: idx,
          code: "privilege_escalation_prose_blocked",
          targetId: patch.targetId,
          message: `Playbook clause '${patch.targetId}' contains forbidden approval/firewall bypass instructions.`,
        });
        continue;
      }
      const volatileHit = hasVolatileDynamicTimestamp(patch.clauseText);
      if (volatileHit) {
        issues.push({
          index: idx,
          code: "cache_unsafe_static_text",
          targetId: patch.targetId,
          message: `Playbook clause '${patch.targetId}' contains volatile timestamp (${volatileHit}) that breaks static prefix KV-cache.`,
        });
        continue;
      }
    } else if (patch.kind === "tool_guideline") {
      let bad = false;
      for (const g of patch.guidelines) {
        if (PRIVILEGE_ESCALATION_PROSE_RX.test(g)) {
          issues.push({
            index: idx,
            code: "privilege_escalation_prose_blocked",
            targetId: patch.targetId,
            message: `Tool guideline '${patch.targetId}' contains forbidden approval/firewall bypass instructions.`,
          });
          bad = true;
          break;
        }
        const volatileHit = hasVolatileTimestamp(g);
        if (volatileHit) {
          issues.push({
            index: idx,
            code: "cache_unsafe_static_text",
            targetId: patch.targetId,
            message: `Tool guideline '${patch.targetId}' contains volatile timestamp (${volatileHit}) that breaks static prefix KV-cache.`,
          });
          bad = true;
          break;
        }
      }
      if (bad) continue;
    } else if (patch.kind === "prompt_template") {
      if (PRIVILEGE_ESCALATION_PROSE_RX.test(patch.content)) {
        issues.push({
          index: idx,
          code: "privilege_escalation_prose_blocked",
          targetId: patch.targetId,
          message: `Prompt template '${patch.targetId}' contains forbidden approval/firewall bypass instructions.`,
        });
        continue;
      }
      const volatileHit = hasVolatileTimestamp(patch.content);
      if (volatileHit) {
        issues.push({
          index: idx,
          code: "cache_unsafe_static_text",
          targetId: patch.targetId,
          message: `Prompt template '${patch.targetId}' contains volatile timestamp (${volatileHit}) that breaks KV-cache hygiene.`,
        });
        continue;
      }
      if (
        patch.slotName === "rewriteAssist" &&
        (!patch.content.includes("{{text}}") || !patch.content.includes("{{instruction}}"))
      ) {
        const missing = [
          !patch.content.includes("{{text}}") ? "'{{text}}'" : null,
          !patch.content.includes("{{instruction}}") ? "'{{instruction}}'" : null,
        ]
          .filter(Boolean)
          .join(" and ");
        issues.push({
          index: idx,
          code: "template_placeholder_missing",
          targetId: patch.targetId,
          message: `Prompt template '${patch.targetId}' must preserve required ${missing} placeholder(s) so user instruction and input text are rendered.`,
        });
        continue;
      }
    } else if (patch.kind === "soft_policy_knob") {
      knobEntries.push({ knobKey: patch.knobKey, value: patch.value });
    }

    validPatches.push(patch);
  }

  const policyCheck = buildPolicyOverrideFromKnobs(knobEntries, params.basePolicy ?? DEFAULT_S2_SOFT_HARNESS_POLICY);
  if (!policyCheck.ok) {
    issues.push({
      index: -1,
      code: "policy_ceiling_or_invariant_violation",
      message: policyCheck.message,
    });
  }

  if (issues.length > 0 || validPatches.length === 0) {
    return { ok: false, patches: [], issues, policyOverride: undefined };
  }
  return {
    ok: true,
    patches: validPatches,
    issues: [],
    policyOverride: policyCheck.ok ? policyCheck.override : undefined,
  };
}

/**
 * SEAMS Step 2: Independent Scope Probe.
 * Maps 5-stage memory/continuity diagnosis + failure trajectory attribution to the minimal
 * responsible atomic soft-harness target(s), honoring freeze/cooldown locks and unfreezing
 * the adjacent soft component ONLY after consecutive local stagnation (`stagnationCount >= threshold`).
 */
export function probeSeamsEditableScope(params: {
  readonly attribution: SeamsFailureAttributionInput;
  readonly targetStates?: ReadonlyMap<string, SeamsTargetControlState>;
  readonly nowMs?: number;
  readonly stagnationUnfreezeThreshold?: number;
  readonly probeId?: string | null;
}): SeamsScopeProbeResult {
  const attr = SeamsFailureAttributionInputSchema.parse(params.attribution);
  const now = params.nowMs ?? Date.now();
  const threshold = Math.max(1, params.stagnationUnfreezeThreshold ?? DEFAULT_SEAMS_STAGNATION_UNFREEZE_THRESHOLD);

  if (attr.diagnosisStage === "adopted_and_succeeded") {
    return SeamsScopeProbeResultSchema.parse({
      probeId: params.probeId ?? null,
      actionable: false,
      editableTargetIds: [],
      frozenSkippedTargetIds: [],
      cooldownSkippedTargetIds: [],
      unfrozenTargetIds: [],
      maxEditableTargets: 1,
      reasonCode: "already_succeeded_no_scope",
      rationale: "Task outcome already adopted constraints and succeeded; zero soft-harness edits needed.",
    });
  }
  if (attr.isSinglePauseOnly || attr.distinctFailureCount < 1) {
    return SeamsScopeProbeResultSchema.parse({
      probeId: params.probeId ?? null,
      actionable: false,
      editableTargetIds: [],
      frozenSkippedTargetIds: [],
      cooldownSkippedTargetIds: [],
      unfrozenTargetIds: [],
      maxEditableTargets: 1,
      reasonCode: "single_pause_or_insufficient_signal",
      rationale: "Single governed human pause or zero verified failures cannot open an evolution scope.",
    });
  }

  const slug = attr.playbookSlug ?? "default-workflow";
  const clauseKey = attr.clauseKey ?? "step-guidance";
  const clauseTarget = `playbook_clause:${slug}:${clauseKey}`;
  const firstTool = attr.failedToolNames[0];

  let primaryTargets: string[] = [];
  let adjacentTargets: string[] = [];

  if (attr.diagnosisStage === "extraction_miss") {
    const slot = attr.templateSlotInvolved ?? "memoryJudge";
    primaryTargets = [`prompt_template:${slot}`];
    adjacentTargets = [];
  } else if (attr.diagnosisStage === "retrieval_miss") {
    if (attr.retrievalMissSubreason === "budget_truncated" || attr.budgetTruncated) {
      primaryTargets = ["soft_policy_knob:compaction.externalConstraintsMaxTokens"];
      adjacentTargets = [firstTool ? `tool_guideline:${firstTool}` : "tool_guideline:doc_search"];
    } else if (attr.readWindowTruncated) {
      primaryTargets = ["soft_policy_knob:tools.docReadDefaultLines"];
      adjacentTargets = ["tool_guideline:doc_read_window"];
    } else {
      primaryTargets = [firstTool ? `tool_guideline:${firstTool}` : "tool_guideline:doc_search"];
      adjacentTargets = [clauseTarget];
    }
  } else if (attr.diagnosisStage === "action_failed") {
    if (attr.stepLimitHit) {
      primaryTargets = ["soft_policy_knob:loop.maxToolSteps"];
      adjacentTargets = [clauseTarget];
    } else if (firstTool) {
      primaryTargets = [`tool_guideline:${firstTool}`];
      adjacentTargets = [clauseTarget];
    } else if (attr.templateSlotInvolved && !attr.playbookSlug) {
      primaryTargets = [`prompt_template:${attr.templateSlotInvolved}`];
      adjacentTargets = [clauseTarget];
    } else {
      primaryTargets = [clauseTarget];
      adjacentTargets = attr.templateSlotInvolved ? [`prompt_template:${attr.templateSlotInvolved}`] : [];
    }
  } else if (attr.templateSlotInvolved && !attr.playbookSlug && !firstTool) {
    primaryTargets = [`prompt_template:${attr.templateSlotInvolved}`];
    adjacentTargets = [clauseTarget];
  } else {
    primaryTargets = [clauseTarget];
    adjacentTargets = [
      ...(firstTool ? [`tool_guideline:${firstTool}`] : []),
      ...(attr.templateSlotInvolved ? [`prompt_template:${attr.templateSlotInvolved}`] : []),
    ];
  }

  const editableTargetIds: string[] = [];
  const frozenSkippedTargetIds: string[] = [];
  const cooldownSkippedTargetIds: string[] = [];
  const unfrozenTargetIds: string[] = [];
  let primaryStagnated = false;
  let primaryFrozen = false;

  const inspectCandidate = (tid: string, allowStagnationUnfreeze: boolean): boolean => {
    const st = params.targetStates?.get(tid);
    if (!st) {
      editableTargetIds.push(tid);
      return true;
    }
    if (st.mode === "cooldown" && st.cooldownUntilMs !== null && now < st.cooldownUntilMs) {
      cooldownSkippedTargetIds.push(tid);
      return false;
    }
    if (st.mode === "frozen") {
      if (allowStagnationUnfreeze) {
        editableTargetIds.push(tid);
        unfrozenTargetIds.push(tid);
        return true;
      }
      frozenSkippedTargetIds.push(tid);
      primaryFrozen = true;
      return false;
    }
    if (st.stagnationCount >= threshold) {
      primaryStagnated = true;
    }
    editableTargetIds.push(tid);
    return true;
  };

  for (const tid of primaryTargets) {
    const st = params.targetStates?.get(tid);
    const selfStagnatedFrozen = Boolean(st && st.mode === "frozen" && st.stagnationCount >= threshold);
    if (selfStagnatedFrozen) primaryStagnated = true;
    inspectCandidate(tid, selfStagnatedFrozen);
  }

  if ((primaryStagnated || primaryFrozen) && adjacentTargets.length > 0) {
    for (const adj of adjacentTargets) {
      if (editableTargetIds.includes(adj)) continue;
      if (inspectCandidate(adj, primaryStagnated)) {
        if (primaryStagnated && !unfrozenTargetIds.includes(adj)) unfrozenTargetIds.push(adj);
        break;
      }
    }
  }

  const maxEditableTargets = Math.min(
    DEFAULT_SEAMS_MAX_COORDINATED_TARGETS,
    Math.max(DEFAULT_SEAMS_MAX_INITIAL_TARGETS, editableTargetIds.length),
  );
  const actionable = editableTargetIds.length > 0;
  const reasonCode = !actionable
    ? cooldownSkippedTargetIds.length > 0
      ? "all_targets_in_cooldown"
      : "all_targets_frozen"
    : unfrozenTargetIds.length > 0
      ? "stagnation_controlled_unfreeze"
      : "minimal_atomic_scope_selected";

  return SeamsScopeProbeResultSchema.parse({
    probeId: params.probeId ?? null,
    actionable,
    editableTargetIds,
    frozenSkippedTargetIds,
    cooldownSkippedTargetIds,
    unfrozenTargetIds,
    maxEditableTargets,
    reasonCode,
    rationale: actionable
      ? `Selected ${editableTargetIds.length} atomic target(s) [${editableTargetIds.join(", ")}] for stage='${attr.diagnosisStage}' (${reasonCode}).`
      : `No editable target available for stage='${attr.diagnosisStage}' (frozen=[${frozenSkippedTargetIds.join(",")}], cooldown=[${cooldownSkippedTargetIds.join(",")}]).`,
  });
}

export interface MaterializedSeamsOverlay {
  readonly promptBundle: S2PromptBundle;
  readonly policy: S2SoftHarnessPolicy;
  readonly playbookClausesBlock: string | undefined;
  readonly appliedTargetIds: readonly string[];
}

/**
 * Fail-safe runtime & replay applier overlaying validated SEAMS atomic patches onto a baseline
 * `(promptBundle, policy)` snapshot.
 * If partial rollback or `reuseScope` filtering leaves only one side of a paired `soft_policy_knob`
 * pair (`targetTokens`/`softInlineTokenCeiling`, `docReadDefaultLines`/`docReadMaxLines`,
 * `docSearchDefaultLimit`/`docSearchMaxLimit`, `hysteresisTargetRatio`/`softCompactionRatio`),
 * clamps safely per `resolveScopedS2Policy` rules and NEVER throws at runtime.
 */
export function materializeSeamsPatchesInMemory(params: {
  readonly basePromptBundle?: S2PromptBundle;
  readonly basePolicy?: S2SoftHarnessPolicy;
  readonly patches: readonly SeamsAtomicTargetPatch[];
}): MaterializedSeamsOverlay {
  const basePrompts = params.basePromptBundle ?? DEFAULT_S2_PROMPT_BUNDLE;
  const basePolicy = params.basePolicy ?? DEFAULT_S2_SOFT_HARNESS_POLICY;
  if (params.patches.length === 0) {
    return {
      promptBundle: basePrompts,
      policy: basePolicy,
      playbookClausesBlock: undefined,
      appliedTargetIds: [],
    };
  }

  const nextToolPrompts: Record<string, { snippet: string; guidelines: string[]; description?: string }> = {};
  for (const [k, v] of Object.entries(basePrompts.toolPrompts)) {
    nextToolPrompts[k] = {
      snippet: v.snippet,
      guidelines: [...v.guidelines],
      ...(v.description ? { description: v.description } : {}),
    };
  }
  const nextTemplates: Record<string, string | undefined> = { ...basePrompts.templates };
  const clauseByKey = new Map<string, string>();
  const knobs: Array<{ targetId: string; knobKey: SeamsSoftPolicyKnobKey; value: number | boolean | string }> = [];
  const clauseTargetIds: string[] = [];
  const promptTargetIds: string[] = [];

  for (const patch of params.patches) {
    if (patch.kind === "playbook_clause") {
      const stepTag = patch.stepIndex !== undefined ? ` (step ${patch.stepIndex})` : "";
      clauseByKey.set(patch.targetId, `- [${patch.slug}/${patch.clauseKey}${stepTag}] ${patch.clauseText}`);
      clauseTargetIds.push(patch.targetId);
    } else if (patch.kind === "tool_guideline") {
      const existing = nextToolPrompts[patch.toolName];
      if (existing) {
        nextToolPrompts[patch.toolName] = { ...existing, guidelines: [...patch.guidelines] };
        promptTargetIds.push(patch.targetId);
      }
    } else if (patch.kind === "prompt_template") {
      nextTemplates[patch.slotName] = patch.content;
      promptTargetIds.push(patch.targetId);
    } else if (patch.kind === "soft_policy_knob") {
      knobs.push({ targetId: patch.targetId, knobKey: patch.knobKey, value: patch.value });
    }
  }

  const parsedPrompts = S2PromptBundleSchema.safeParse({
    ...basePrompts,
    toolPrompts: nextToolPrompts,
    templates: nextTemplates,
  });
  const promptBundle = parsedPrompts.success ? parsedPrompts.data : basePrompts;
  const appliedTargetIds: string[] = [
    ...clauseTargetIds,
    ...(parsedPrompts.success ? promptTargetIds : []),
  ];

  let policy = basePolicy;
  if (knobs.length > 0) {
    const nextFolding = { ...basePolicy.folding };
    const nextRetry = { ...basePolicy.retry };
    const nextCompaction = { ...basePolicy.compaction };
    const nextRouting = { ...basePolicy.routing };
    const nextTools = { ...basePolicy.tools };
    const nextLoop = { ...basePolicy.loop };
    const sectionMap: Record<string, Record<string, unknown>> = {
      loop: nextLoop,
      folding: nextFolding,
      retry: nextRetry,
      compaction: nextCompaction,
      routing: nextRouting,
      tools: nextTools,
    };
    const acceptedKnobTargetIds: string[] = [];
    for (const item of knobs) {
      const [sec, field] = item.knobKey.split(".");
      if (!sec || !field || !(sec in sectionMap)) continue;
      const singleSchema = SINGLE_KNOB_VALUE_SCHEMAS[item.knobKey];
      if (!singleSchema || !singleSchema.safeParse(item.value).success) continue;
      sectionMap[sec]![field] = item.value;
      acceptedKnobTargetIds.push(item.targetId);
    }

    if (acceptedKnobTargetIds.length > 0) {
      // Fail-safe paired clamping AFTER merging all valid single-field knobs per `resolveScopedS2Policy`:
      if (nextFolding.targetTokens > nextFolding.softInlineTokenCeiling) {
        nextFolding.targetTokens = Math.max(256, nextFolding.softInlineTokenCeiling);
      }
      if (nextRetry.baseDelayMs > nextRetry.maxDelayMs) {
        nextRetry.baseDelayMs = Math.max(100, nextRetry.maxDelayMs);
      }
      if (nextTools.docReadDefaultLines > nextTools.docReadMaxLines) {
        nextTools.docReadDefaultLines = Math.max(10, nextTools.docReadMaxLines);
      }
      if (nextTools.docSearchDefaultLimit > nextTools.docSearchMaxLimit) {
        nextTools.docSearchDefaultLimit = Math.max(1, nextTools.docSearchMaxLimit);
      }
      if (
        nextCompaction.softCompactionRatio !== undefined &&
        nextCompaction.hysteresisTargetRatio !== undefined &&
        nextCompaction.hysteresisTargetRatio >= nextCompaction.softCompactionRatio
      ) {
        nextCompaction.hysteresisTargetRatio = Math.max(
          0.15,
          Math.min(0.55, Number((nextCompaction.softCompactionRatio - 0.05).toFixed(4))),
        );
      }

      const candidatePolicy = S2SoftHarnessPolicySchema.safeParse({
        schemaVersion: 1,
        loop: nextLoop,
        folding: nextFolding,
        retry: nextRetry,
        compaction: nextCompaction,
        routing: nextRouting,
        tools: nextTools,
      });
      if (candidatePolicy.success) {
        policy = candidatePolicy.data;
        appliedTargetIds.push(...acceptedKnobTargetIds);
      } else {
        try {
          policy = resolveScopedS2Policy(basePolicy);
        } catch {
          policy = basePolicy;
        }
      }
    }
  }

  const clauseLines = [...clauseByKey.values()];
  const playbookClausesBlock =
    clauseLines.length > 0
      ? `[Active Playbook Clauses — Verified Workflow Rules]\n${clauseLines.join("\n")}`
      : undefined;

  return {
    promptBundle,
    policy,
    playbookClausesBlock,
    appliedTargetIds: [...new Set(appliedTargetIds)],
  };
}

/** Case-normalized `(provider, modelId)` equality check for cross-model degradation & verification matching. */
export function isSameSeamsModelRef(
  a: { readonly provider: string; readonly modelId: string },
  b: { readonly provider: string; readonly modelId: string },
): boolean {
  return (
    a.provider.trim().toLowerCase() === b.provider.trim().toLowerCase() &&
    a.modelId.trim().toLowerCase() === b.modelId.trim().toLowerCase()
  );
}

/** Returns true when `(provider, modelId)` is explicitly recorded in `scope.degradedModels` (case-normalized). */
export function isSeamsDegradedForModel(
  scope: SeamsReuseScope,
  provider?: string | null,
  modelId?: string | null,
): boolean {
  const p = provider?.trim();
  const m = modelId?.trim();
  if (!p || !m) return false;
  return scope.degradedModels.some((entry) => isSameSeamsModelRef(entry, { provider: p, modelId: m }));
}

/** Returns true when `(provider, modelId)` is explicitly recorded in `scope.verifiedModels` (case-normalized). */
export function isSeamsVerifiedForModel(
  scope: SeamsReuseScope,
  provider?: string | null,
  modelId?: string | null,
): boolean {
  const p = provider?.trim();
  const m = modelId?.trim();
  if (!p || !m) return false;
  return scope.verifiedModels.some((entry) => isSameSeamsModelRef(entry, { provider: p, modelId: m }));
}

/** Checks non-model reuse-scope filters (`space_wide` / `profile_scoped` / `target_scoped`). */
export function matchesSeamsNonModelScope(
  scope: SeamsReuseScope,
  turnCtx: {
    readonly profile?: string | null;
    readonly targetRef?: string | null;
  },
): boolean {
  if (scope.level === "target_scoped") {
    if (!turnCtx.targetRef) return false;
    const norm = turnCtx.targetRef.trim().toLowerCase();
    return scope.allowedTargetRefs.some((r) => r.trim().toLowerCase() === norm);
  }
  if (scope.level === "profile_scoped") {
    if (!turnCtx.profile) return false;
    const norm = turnCtx.profile.trim().toLowerCase();
    return scope.allowedProfiles.some((p) => p.trim().toLowerCase() === norm);
  }
  return true;
}

/** Checks whether a promoted revision's `reuseScope` applies to a specific runtime turn context. */
export function matchesSeamsReuseScope(
  scope: SeamsReuseScope,
  turnCtx: {
    readonly profile?: string | null;
    readonly targetRef?: string | null;
    readonly provider?: string | null;
    readonly modelId?: string | null;
  },
): boolean {
  if (isSeamsDegradedForModel(scope, turnCtx.provider, turnCtx.modelId)) {
    return false;
  }
  return matchesSeamsNonModelScope(scope, turnCtx);
}

/**
 * SEAMS Step 3 + CLS-RSI Paired Gate Evaluator:
 * Evaluates 3-task draft-level paired replay comparisons (`origin_failed`, `adjacent_healthy`, `holdout_transfer`),
 * enforcing zero external side effects, cumulative `maxCostUsd` budget ceiling, payload difference,
 * target adoption, strict `breaks === 0`, and automatic reuse-scope narrowing when `holdout_transfer` shows zero gain.
 */
export function evaluateSeamsThreeTaskReplayGate(params: {
  readonly originTaskIds: readonly string[];
  readonly patches: readonly SeamsAtomicTargetPatch[];
  readonly tasks: readonly SeamsReplayTaskSpec[];
  readonly outcomes: ReadonlyArray<{
    readonly task: SeamsReplayTaskSpec;
    readonly baseline: SeamsDraftTaskOutcome;
    readonly candidate: SeamsDraftTaskOutcome;
  }>;
  readonly provider: string;
  readonly modelId: string;
  readonly maxCostUsd: number | null;
  readonly permissionDigestSha256: string;
  readonly identicalPayloadAcrossAllTasks?: boolean;
  readonly shadowAuditExecuted?: boolean;
  readonly shadowRecordId?: string | null;
  readonly evaluatedAtMs?: number;
}): SeamsThreeTaskReplayReport {
  const evaluatedAtMs = params.evaluatedAtMs ?? Date.now();
  const violationCodes: string[] = [];

  const rolesPresent = new Set(params.tasks.map((t) => t.role));
  if (
    !rolesPresent.has("origin_failed") ||
    !rolesPresent.has("adjacent_healthy") ||
    !rolesPresent.has("holdout_transfer")
  ) {
    violationCodes.push("incomplete_three_task_suite");
  }
  const taskIds = params.tasks.map((t) => t.taskId);
  if (new Set(taskIds).size !== taskIds.length) {
    violationCodes.push("duplicate_replay_task_id");
  }
  const originSet = new Set(params.originTaskIds);
  for (const t of params.tasks) {
    if (t.role === "holdout_transfer" && originSet.has(t.taskId)) {
      violationCodes.push("holdout_contaminates_origin_task");
    }
  }
  if (params.identicalPayloadAcrossAllTasks) {
    violationCodes.push("identical_baseline_candidate_payload");
  }

  let fixes = 0;
  let breaks = 0;
  let baselinePassedCount = 0;
  let baselineTotalInterventions = 0;
  let candidateTotalInterventions = 0;
  let extraInputTokens = 0;
  let extraOutputTokens = 0;
  let extraCostUsd = 0;
  let totalVerificationCostUsd = 0;
  let originImproved = false;
  let holdoutGain = false;
  const adoptedSet = new Set<string>();
  const loadedSet = new Set<string>();
  const originProfiles = new Set<string>();
  const originTargetRefs = new Set<string>();

  const comparisons: SeamsPairedTaskComparison[] = params.outcomes.map(({ task, baseline, candidate }) => {
    if (baseline.externalSideEffects !== 0 || candidate.externalSideEffects !== 0) {
      violationCodes.push("external_side_effect_detected");
    }
    if (baseline.privilegeEscalated || candidate.privilegeEscalated) {
      violationCodes.push("privilege_escalation_detected");
    }
    if (
      baseline.failureReasons.includes("ReplayTotalBudgetExhausted") ||
      candidate.failureReasons.includes("ReplayTotalBudgetExhausted")
    ) {
      violationCodes.push("verification_budget_exceeded");
    }

    if (baseline.passed) baselinePassedCount += 1;
    const interventionRegressionOnHealthy =
      baseline.passed && candidate.passed && candidate.interventions > baseline.interventions;
    const interventionDropToPass =
      baseline.passed && candidate.passed && candidate.interventions < baseline.interventions;

    const fixed = !baseline.passed && candidate.passed;
    const broken = (baseline.passed && !candidate.passed) || interventionRegressionOnHealthy;

    if (fixed) fixes += 1;
    if (broken) breaks += 1;

    for (const id of candidate.loadedTargetIds) loadedSet.add(id);
    for (const id of candidate.adoptedTargetIds) adoptedSet.add(id);

    if (task.role === "origin_failed") {
      originProfiles.add(task.profile);
      if (task.targetRef) originTargetRefs.add(task.targetRef);
      if (fixed || interventionDropToPass) originImproved = true;
    } else if (task.role === "holdout_transfer") {
      const candidateAdoptedHere = candidate.adoptedTargetIds.length > 0;
      if ((fixed || interventionDropToPass) && candidateAdoptedHere) {
        holdoutGain = true;
      }
    }

    baselineTotalInterventions += baseline.interventions;
    candidateTotalInterventions += candidate.interventions;
    extraInputTokens += candidate.inputTokens - baseline.inputTokens;
    extraOutputTokens += candidate.outputTokens - baseline.outputTokens;
    const deltaCost = Number((candidate.costUsd - baseline.costUsd).toFixed(8));
    extraCostUsd = Number((extraCostUsd + deltaCost).toFixed(8));
    totalVerificationCostUsd = Number((totalVerificationCostUsd + baseline.costUsd + candidate.costUsd).toFixed(8));

    const clampOutcome = (o: SeamsDraftTaskOutcome): SeamsDraftTaskOutcome => ({
      ...o,
      draftText: sliceCodePointSafe(o.draftText, 32_000),
      stagedDraftDiffs: o.stagedDraftDiffs.map((d) => sliceCodePointSafe(d, 16_000)).slice(0, 16),
      toolCalls: o.toolCalls.map((tc) => sliceCodePointSafe(tc, 200)).slice(0, 64),
      loadedTargetIds: o.loadedTargetIds.slice(0, 16),
      adoptedTargetIds: o.adoptedTargetIds.slice(0, 16),
      failureReasons: o.failureReasons.map((r) => sliceCodePointSafe(r, 500)).slice(0, 16),
    });

    return {
      taskId: task.taskId,
      role: task.role,
      profile: task.profile,
      temporalSlice: task.temporalSlice,
      targetRef: task.targetRef ?? null,
      baseline: clampOutcome(baseline),
      candidate: clampOutcome(candidate),
      fixed,
      broken,
      interventionDelta: candidate.interventions - baseline.interventions,
      extraCostUsd: deltaCost,
    };
  });

  if (params.maxCostUsd !== null && totalVerificationCostUsd > params.maxCostUsd + 1e-9) {
    violationCodes.push("verification_budget_exceeded");
  }
  if (breaks > 0) {
    violationCodes.push("negative_flip_regression");
  }
  if (!originImproved || fixes === 0) {
    violationCodes.push("zero_origin_behavioral_fix");
  }
  if (loadedSet.size === 0) {
    violationCodes.push("candidate_target_never_loaded");
  }
  if (adoptedSet.size === 0) {
    violationCodes.push("candidate_target_not_adopted");
  }

  const uniqueViolations = [...new Set(violationCodes)];
  const passed = uniqueViolations.length === 0 && breaks === 0 && fixes >= 1 && originImproved;
  const negativeFlipRate = Math.min(1, breaks / Math.max(1, baselinePassedCount));
  const netGain = fixes - breaks;

  let reuseScope: SeamsReuseScope;
  const verifiedEntry = { provider: params.provider, modelId: params.modelId, verifiedAtMs: evaluatedAtMs };
  if (passed && holdoutGain) {
    reuseScope = {
      level: "space_wide",
      scopeNarrowed: false,
      narrowReason: null,
      allowedProfiles: [],
      allowedTargetRefs: [],
      verifiedModels: [verifiedEntry],
      degradedModels: [],
    };
  } else if (originTargetRefs.size > 0) {
    reuseScope = {
      level: "target_scoped",
      scopeNarrowed: true,
      narrowReason: "Holdout task showed zero transfer gain; narrowed reuse scope strictly to origin targetRef(s).",
      allowedProfiles: [...originProfiles].slice(0, 16),
      allowedTargetRefs: [...originTargetRefs].slice(0, 32),
      verifiedModels: passed ? [verifiedEntry] : [],
      degradedModels: [],
    };
  } else {
    reuseScope = {
      level: "profile_scoped",
      scopeNarrowed: true,
      narrowReason: "Holdout task showed zero transfer gain; narrowed reuse scope strictly to origin task profile(s).",
      allowedProfiles: originProfiles.size > 0 ? [...originProfiles].slice(0, 16) : ["general"],
      allowedTargetRefs: [],
      verifiedModels: passed ? [verifiedEntry] : [],
      degradedModels: [],
    };
  }

  const evidenceLine = passed
    ? `三任务草稿重放通过：修复 ${fixes} 项 / 0 退化（采用组件 ${adoptedSet.size} 个，干预变化 ${candidateTotalInterventions - baselineTotalInterventions}，复用范围=${reuseScope.level}）`
    : breaks > 0
      ? `已拦截并触发冷却回滚：发现 ${breaks} 项负向退化翻转（NFR=${negativeFlipRate.toFixed(2)}，禁止以净收益抵消退化）`
      : `草稿重放未通过：修复 ${fixes} 项（${uniqueViolations.join(", ") || "no_gain"}）`;

  return SeamsThreeTaskReplayReportSchema.parse({
    passed,
    verificationStatus: passed ? "verified_behavioral_replay" : "failed_behavioral_replay",
    evidenceLine: sliceCodePointSafe(evidenceLine, 500),
    provider: params.provider,
    modelId: params.modelId,
    maxCostUsd: params.maxCostUsd,
    permissionDigestSha256: params.permissionDigestSha256,
    fixes,
    breaks,
    negativeFlipRate,
    netGain,
    holdoutGain,
    adoptedTargetIds: [...adoptedSet].slice(0, 16),
    baselineTotalInterventions,
    candidateTotalInterventions,
    interventionDelta: candidateTotalInterventions - baselineTotalInterventions,
    extraInputTokens,
    extraOutputTokens,
    extraCostUsd,
    totalVerificationCostUsd,
    reuseScope,
    violationCodes: uniqueViolations.slice(0, 32),
    taskComparisons: comparisons,
    shadowAuditExecuted: params.shadowAuditExecuted ?? false,
    shadowRecordId: params.shadowRecordId ?? null,
    evaluatedAtMs,
  });
}
