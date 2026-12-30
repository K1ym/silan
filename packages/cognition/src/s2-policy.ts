import crypto from "node:crypto";
import {
  S2PromptBundleSchema,
  S2SoftHarnessPolicyOverrideSchema,
  S2SoftHarnessPolicySchema,
  type S2PromptBundle,
  type S2SoftHarnessPolicy,
  type S2SoftHarnessPolicyOverride,
} from "../../contracts/src/index.ts";
import { GENERATED_DEFAULT_S2_PROMPT_BUNDLE } from "./s2-default-prompts.generated.ts";

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

export const DEFAULT_S2_SOFT_HARNESS_POLICY: S2SoftHarnessPolicy = deepFreeze(
  S2SoftHarnessPolicySchema.parse({}),
);

/**
 * Default offline S2 prompt bundle — generated verbatim from `config/s2/prompts/`
 * via `node scripts/generate-s2-prompts.ts` (zero FS I/O in Ring-1.5).
 */
export const DEFAULT_S2_PROMPT_BUNDLE: S2PromptBundle = deepFreeze(
  S2PromptBundleSchema.parse(GENERATED_DEFAULT_S2_PROMPT_BUNDLE),
);

/** Canonical static preamble — byte-identical to `config/s2/prompts/system-preamble.md` & `STATIC_SILAN_SYSTEM_PREFIX`. */
export const DEFAULT_S2_SYSTEM_PREAMBLE: string = DEFAULT_S2_PROMPT_BUNDLE.systemPreamble;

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
