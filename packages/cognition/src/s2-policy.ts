import crypto from "node:crypto";
import {
  S2PromptBundleSchema,
  S2SoftHarnessPolicyOverrideSchema,
  S2SoftHarnessPolicySchema,
  type S2PromptBundle,
  type S2SoftHarnessPolicy,
  type S2SoftHarnessPolicyOverride,
} from "../../contracts/src/index.ts";

/** Canonical static preamble — byte-identical to `config/s2/prompts/system-preamble.md` & `STATIC_SILAN_SYSTEM_PREFIX`. */
export const DEFAULT_S2_SYSTEM_PREAMBLE = [
  "You are Silan, a local-first personal Agent OS governing context and execution.",
  "Follow verified Living Synthesis constraints, honor human-stated rules and negations verbatim, and cite memory evidence quotes.",
  "Never echo raw credentials or secrets. Surface invalidated assumptions when counter-evidence triggers a deliberation flip.",
].join("\n");

export const DEFAULT_S2_SOFT_HARNESS_POLICY: S2SoftHarnessPolicy = Object.freeze(
  S2SoftHarnessPolicySchema.parse({}),
);

export const DEFAULT_S2_PROMPT_BUNDLE: S2PromptBundle = Object.freeze(
  S2PromptBundleSchema.parse({
    schemaVersion: 1,
    systemPreamble: DEFAULT_S2_SYSTEM_PREAMBLE,
    toolPrompts: {
      doc_catalog: {
        snippet:
          "Inspect mounted workspace files, Dynamic Note outlines, and available connector summaries before guessing paths.",
        guidelines: ["Check doc_catalog or doc_search before assuming file paths or note IDs."],
      },
      doc_read_window: {
        snippet:
          "Read bounded line windows of mounted files (returns sha256 and existed state), Dynamic Note sections (returns baseRevision), or lossless conversation history turns (targetKind: history_turn with turnId).",
        guidelines: [
          "Always inspect a file or note with doc_read_window before proposing edits so sha256 and baseRevision stay exact.",
          "After locating a hit with doc_search(sources: [\"history\"]), inspect the bounded turn text and paired trace excerpts via doc_read_window(targetKind: \"history_turn\", turnId).",
        ],
      },
      doc_search: {
        snippet:
          "Search across mounted workspace files, Dynamic Notes, Space memory projections, and (opt-in sources: [\"history\"]) lossless conversation history & encrypted S2 tool traces without spawning a host shell.",
        guidelines: [
          "Prefer doc_search to locate specific terms, figures, or quotes across large workspaces before opening full windows.",
          "Include \"history\" in doc_search sources when searching for exact error messages, buried tool outputs, or verbatim quotes from earlier sessions not captured in distilled memory.",
        ],
      },
      recall_evidence: {
        snippet: "Losslessly read back paginated chunks of any previously folded tool result by resultId.",
        guidelines: [
          "When a tool output has been folded into a compact stub, call recall_evidence with the exact resultId to inspect details.",
        ],
      },
      activate_tools: {
        snippet:
          "Activate additional authorized Space or workspace tools on demand when the user request requires capabilities not yet mounted.",
        guidelines: [
          "If a task requires a listed deferred capability, call activate_tools with the exact tool names first.",
        ],
      },
      sandbox_compute: {
        snippet:
          "Run isolated zero-network Node or Python computations for exact arithmetic, tables, CSV reconciliation, or structured validation.",
        guidelines: [
          "Use sandbox_compute for non-trivial arithmetic, totals, percentages, ledger checks, or data transformations instead of mental math.",
        ],
      },
      note_patch_blocks: {
        snippet:
          "Apply structured block updates to a Dynamic Note with baseRevision concurrency protection and human-block safeguards.",
        guidelines: ["Pass the exact baseRevision read from doc_read_window when updating a Dynamic Note."],
      },
      files_patch_batch: {
        snippet:
          "Stage or commit an atomic co-edit across mounted files and Dynamic Notes with expectedPreState verification, unified diff preview, and one-click undo.",
        guidelines: [
          "Keep files_patch_batch atomic and supply exact expectedPreState (existed and sha256) for every target file.",
        ],
      },
      verify_recipe: {
        snippet:
          "Run a Space-configured verification recipe inside the isolated sandbox and return deterministic pass/fail evidence.",
        guidelines: [
          "Run verify_recipe after material edits whenever a relevant Space verification recipe is configured.",
        ],
      },
      request_confirmation: {
        snippet: "Pause cleanly and request human confirmation before an irreversible or high-impact step.",
        guidelines: [
          "Call request_confirmation before irreversible actions or when human judgment is explicitly required.",
        ],
      },
    },
    compaction: {
      systemPrompt:
        "You summarize multi-step workspace conversations faithfully into concise working checkpoints without dropping constraints, current-period exceptions, overturn premises, facts, or references.",
      initialPrompt:
        "Summarize the earlier multi-step conversation into Goal & User Constraints (preserving rules, negations, current-period exceptions with restoration terms, and overturn premises), Completed Progress & Verified Facts (including exact numbers and draft/delivery status), Open Decisions & Remaining Next Steps, and Critical Working Context. For verbatim quotes, exact figures, prior decision rationales, or draft status from compacted turns, call doc_search(sources: [\"history\"]) and doc_read_window(targetKind: \"history_turn\", turnId). Never fabricate results or include raw secrets.",
      updatePrompt:
        "Update the existing checkpoint summary with newly completed steps while preserving all still-relevant goals, constraints, current-period exceptions, overturn premises, verified facts, draft/delivery status, and file/note/evidence references. Use doc_search(sources: [\"history\"]) and doc_read_window(targetKind: \"history_turn\", turnId) whenever verbatim history recovery is needed.",
    },
    templates: {},
  }),
);

export function canonicalPolicyJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalPolicyJson(v)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalPolicyJson(v)}`).join(",")}}`;
}

export function computePromptBundleHash(bundle: S2PromptBundle): string {
  return crypto.createHash("sha256").update(canonicalPolicyJson(bundle)).digest("hex");
}

export function computePolicyHash(policy: S2SoftHarnessPolicy): string {
  return crypto.createHash("sha256").update(canonicalPolicyJson(policy)).digest("hex");
}

function mergeDefined<T extends Record<string, unknown>>(base: T, patch?: Partial<T>): T {
  if (!patch) return { ...base };
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined) out[k] = v;
  }
  return out as T;
}

/**
 * Deep-merges soft harness policy overrides in order (`default -> global -> space -> bot -> playbook -> request`),
 * strips `scopedOverrides` from the resolved effective run policy, and re-validates the merged object against
 * `S2SoftHarnessPolicySchema` (enforcing `.strict()`, cross-field invariants, and `S2_HARD_KERNEL_CEILINGS`).
 */
export function mergeS2HarnessPolicy(
  base: S2SoftHarnessPolicy,
  ...overrides: Array<S2SoftHarnessPolicyOverride | undefined | null>
): S2SoftHarnessPolicy {
  let acc: Omit<S2SoftHarnessPolicy, "scopedOverrides"> = {
    schemaVersion: 1,
    loop: { ...base.loop },
    folding: { ...base.folding },
    retry: { ...base.retry },
    compaction: { ...base.compaction },
    routing: { ...base.routing },
    tools: { ...base.tools },
  };
  for (const rawOverride of overrides) {
    if (!rawOverride) continue;
    const ov = S2SoftHarnessPolicyOverrideSchema.parse(rawOverride);
    acc = {
      schemaVersion: 1,
      loop: mergeDefined(acc.loop, ov.loop),
      folding: mergeDefined(acc.folding, ov.folding),
      retry: mergeDefined(acc.retry, ov.retry),
      compaction: mergeDefined(acc.compaction, ov.compaction),
      routing: mergeDefined(acc.routing, ov.routing),
      tools: mergeDefined(acc.tools, ov.tools),
    };
  }
  return S2SoftHarnessPolicySchema.parse(acc);
}

export interface ResolveScopedS2PolicyScopes {
  readonly spaceId?: string | null;
  readonly spaceOverride?: S2SoftHarnessPolicyOverride;
  readonly botId?: string | null;
  readonly playbookId?: string | null;
  readonly playbookStepOverride?: S2SoftHarnessPolicyOverride;
  readonly requestOverride?: S2SoftHarnessPolicyOverride;
}

/**
 * Resolves the 5-tier zero-migration override chain (`default -> global -> space -> bot -> playbook -> request`).
 * Applies overrides tier-by-tier with safe cross-tier partner clamping so two individually valid tiers can never
 * collide into a runtime `502` ZodError (while `mergeS2HarnessPolicy` remains strictly throwing for config writes/reloads).
 */
export function resolveScopedS2Policy(
  globalPolicy: S2SoftHarnessPolicy,
  scopes?: ResolveScopedS2PolicyScopes,
): S2SoftHarnessPolicy {
  const scoped = globalPolicy.scopedOverrides;
  const tiers: Array<S2SoftHarnessPolicyOverride | undefined> = [
    scopes?.spaceId ? scoped?.bySpaceId?.[scopes.spaceId] : undefined,
    scopes?.spaceOverride,
    scopes?.botId ? scoped?.byBotId?.[scopes.botId] : undefined,
    scopes?.playbookId ? scoped?.byPlaybookId?.[scopes.playbookId] : undefined,
    scopes?.playbookStepOverride,
    scopes?.requestOverride,
  ];
  let current: Omit<S2SoftHarnessPolicy, "scopedOverrides"> = {
    schemaVersion: 1,
    loop: { ...globalPolicy.loop },
    folding: { ...globalPolicy.folding },
    retry: { ...globalPolicy.retry },
    compaction: { ...globalPolicy.compaction },
    routing: { ...globalPolicy.routing },
    tools: { ...globalPolicy.tools },
  };
  for (const rawOverride of tiers) {
    if (!rawOverride) continue;
    const parsed = S2SoftHarnessPolicyOverrideSchema.safeParse(rawOverride);
    if (!parsed.success) continue;
    const ov = parsed.data;
    const nextFolding = mergeDefined(current.folding, ov.folding);
    if (nextFolding.targetTokens > nextFolding.softInlineTokenCeiling) {
      nextFolding.targetTokens = Math.max(256, nextFolding.softInlineTokenCeiling);
    }
    const nextRetry = mergeDefined(current.retry, ov.retry);
    if (nextRetry.baseDelayMs > nextRetry.maxDelayMs) {
      nextRetry.baseDelayMs = Math.max(100, nextRetry.maxDelayMs);
    }
    const nextTools = mergeDefined(current.tools, ov.tools);
    if (nextTools.docReadDefaultLines > nextTools.docReadMaxLines) {
      nextTools.docReadDefaultLines = Math.max(10, nextTools.docReadMaxLines);
    }
    if (nextTools.docSearchDefaultLimit > nextTools.docSearchMaxLimit) {
      nextTools.docSearchDefaultLimit = Math.max(1, nextTools.docSearchMaxLimit);
    }
    const nextCompaction = mergeDefined(current.compaction, ov.compaction);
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
    current = {
      schemaVersion: 1,
      loop: mergeDefined(current.loop, ov.loop),
      folding: nextFolding,
      retry: nextRetry,
      compaction: nextCompaction,
      routing: mergeDefined(current.routing, ov.routing),
      tools: nextTools,
    };
  }
  return S2SoftHarnessPolicySchema.parse(current);
}

/**
 * Pure single-pass placeholder renderer (`{{key}}`).
 * Uses a replacer callback so `$&`, `$$`, `$'` or currency strings like `$128` are never expanded as RegExp tokens.
 */
export function renderSafePromptTemplate(
  template: string,
  vars: Record<string, string | number | undefined>,
): string {
  return template.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (match, key: string) =>
    Object.hasOwn(vars, key) && vars[key] !== undefined ? String(vars[key]) : match,
  );
}
